import { createHash } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import koffi from 'koffi';
import type { LockSetup, UnlockResult } from '../shared/ipc.js';

/**
 * NOTE-11 (D-216): asks Windows Hello (face, fingerprint or PIN) whether it is the user, for a
 * window of Flint's. Windows' own `UserConsentVerifier`, called through koffi as the rest of Win32 is
 * (docs/05 §1): WinRT is COM, so each call goes through the object's table of functions. The answer
 * comes later, and is looked for rather than called back: a callback would have to be a COM object.
 */

/** `none`: this PC has no Windows Hello set up, or its policy forbids it. */
export type HelloAvailability = LockSetup['hello'];
/** `cancelled` is also a finger or a face that wasn't recognised too often. */
export type HelloResult = UnlockResult;

type Pointer = unknown;

const CLASS = 'Windows.Security.Credentials.UI.UserConsentVerifier';
const STATICS = 'af4f3f91-564c-4ddc-b8b5-973447627c65';
const INTEROP = '39e050c3-4e74-441a-8dc0-b81104df949c';
const ASYNC_INFO = '00000036-0000-0000-c000-000000000046';
/** `IAsyncOperation<T>`, whose ID for a T is made from both (the WinRT type system's rule). */
const ASYNC_OPERATION = '9fc2b0bb-e446-44e2-aa61-9cab8f636af2';
const WINRT_NAMESPACE = '11f47ad5-7b73-42c0-abae-878b1e16adee';

/** A GUID as Windows keeps it in memory: its first three parts are little-endian. */
export function guidBytes(guid: string): Buffer {
  const bytes = Buffer.from(guid.replaceAll('-', ''), 'hex');
  bytes.subarray(0, 4).reverse();
  bytes.subarray(4, 6).reverse();
  bytes.subarray(6, 8).reverse();
  return bytes;
}

/** The ID of `IAsyncOperation` for one of the verifier's enums: a version 5 UUID of its signature. */
export function asyncOperationOf(enumName: string): string {
  const signature = `pinterface({${ASYNC_OPERATION}};enum(${enumName};i4))`;
  const hash = createHash('sha1')
    .update(Buffer.from(WINRT_NAMESPACE.replaceAll('-', ''), 'hex'))
    .update(signature)
    .digest()
    .subarray(0, 16);
  hash.writeUInt8((hash.readUInt8(6) & 0x0f) | 0x50, 6);
  hash.writeUInt8((hash.readUInt8(8) & 0x3f) | 0x80, 8);
  return hash.toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}

function load() {
  const combase = koffi.load('combase.dll');
  const release = koffi.proto('uint32 __stdcall FlintRelease(void *self)');
  const query = koffi.proto(
    'int32 __stdcall FlintQuery(void *self, const uint8_t *iid, _Out_ void **out)',
  );
  const start = koffi.proto('int32 __stdcall FlintStart(void *self, _Out_ void **operation)');
  const ask = koffi.proto(
    'int32 __stdcall FlintAsk(void *self, uintptr_t window, void *message, const uint8_t *iid, _Out_ void **operation)',
  );
  const number = koffi.proto('int32 __stdcall FlintNumber(void *self, _Out_ int32_t *value)');
  const plain = koffi.proto('int32 __stdcall FlintPlain(void *self)');
  return {
    initialize: combase.func('int32 __stdcall RoInitialize(int32 type)') as (
      type: number,
    ) => number,
    createString: combase.func(
      'int32 __stdcall WindowsCreateString(const char16_t *text, uint32 length, _Out_ void **out)',
    ) as (text: string, length: number, out: Pointer[]) => number,
    deleteString: combase.func('int32 __stdcall WindowsDeleteString(void *text)') as (
      text: Pointer,
    ) => number,
    factory: combase.func(
      'int32 __stdcall RoGetActivationFactory(void *name, const uint8_t *iid, _Out_ void **out)',
    ) as (name: Pointer, iid: Buffer, out: Pointer[]) => number,
    /** The function in `slot` of the object's table, called on it. */
    call: (
      object: Pointer,
      slot: number,
      proto: ReturnType<typeof koffi.proto>,
      ...args: unknown[]
    ): number => {
      const table = koffi.decode(object, 'void *') as Pointer;
      const address = koffi.decode(table, slot * 8, 'void *') as Pointer;
      return koffi.call(address, proto, object, ...args) as number;
    },
    protos: { release, query, start, ask, number, plain },
  };
}

let api: ReturnType<typeof load> | null = null;
function winrt(): ReturnType<typeof load> {
  if (!api) {
    api = load();
    // Electron's main thread has COM already: then this says so, and changes nothing.
    api.initialize(0);
  }
  return api;
}

class HelloError extends Error {
  constructor(step: string, code: number) {
    super(`Windows Hello: ${step} failed (0x${(code >>> 0).toString(16)})`);
  }
}

function check(step: string, code: number): void {
  if (code < 0) throw new HelloError(step, code);
}

function withString<T>(text: string, use: (handle: Pointer) => T): T {
  const { createString, deleteString } = winrt();
  const out: Pointer[] = [null];
  check('the text', createString(text, text.length, out));
  try {
    return use(out[0]);
  } finally {
    deleteString(out[0]);
  }
}

function release(object: Pointer): void {
  const { call, protos } = winrt();
  call(object, 2, protos.release);
}

/** The verifier, as the interface `iid`. */
function verifier(iid: string): Pointer {
  const out: Pointer[] = [null];
  withString(CLASS, (name) => check('the verifier', winrt().factory(name, guidBytes(iid), out)));
  return out[0];
}

/** What an operation answers, once it has: 1 is done, 2 cancelled, 3 an error. */
async function answer(
  operation: Pointer,
  every: number,
  /** Taken back when it takes longer: an answer that never comes must not block the next question. */
  atMost: number,
): Promise<number | null> {
  const { call, protos } = winrt();
  const out: Pointer[] = [null];
  let info: Pointer = null;
  try {
    check('its state', call(operation, 0, protos.query, guidBytes(ASYNC_INFO), out));
    info = out[0];
    const until = Date.now() + atMost;
    for (;;) {
      const status: number[] = [0];
      check('its state', call(info, 7, protos.number, status));
      if (status[0] === 1) break;
      if (status[0] !== 0) return null;
      if (Date.now() > until) {
        call(info, 9, protos.plain);
        return null;
      }
      await wait(every);
    }
    const result: number[] = [0];
    check('the answer', call(operation, 8, protos.number, result));
    return result[0] ?? null;
  } finally {
    if (info) {
      call(info, 10, protos.plain);
      release(info);
    }
    release(operation);
  }
}

/** Whether Windows Hello can be asked here. It shows nothing. */
export async function helloAvailability(): Promise<HelloAvailability> {
  try {
    const { call, protos } = winrt();
    const statics = verifier(STATICS);
    const operation: Pointer[] = [null];
    try {
      check('asking', call(statics, 6, protos.start, operation));
    } finally {
      release(statics);
    }
    const state = await answer(operation[0], 10, 5_000);
    return state === 0 ? 'available' : state === 4 ? 'busy' : 'none';
  } catch {
    return 'none';
  }
}

/** Windows' own window over `window`, with `message` in it. One at a time: Windows allows no more. */
export async function askHello(window: bigint, message: string): Promise<HelloResult> {
  try {
    const { call, protos } = winrt();
    const interop = verifier(INTEROP);
    const operation: Pointer[] = [null];
    const iid = guidBytes(
      asyncOperationOf('Windows.Security.Credentials.UI.UserConsentVerificationResult'),
    );
    try {
      withString(message, (text) =>
        check('asking', call(interop, 6, protos.ask, window, text, iid, operation)),
      );
    } finally {
      release(interop);
    }
    const result = await answer(operation[0], 60, 3 * 60_000);
    if (result === 0) return 'verified';
    if (result === 5 || result === 6 || result === null) return 'cancelled';
    return result >= 1 && result <= 3 ? 'none' : 'failed';
  } catch {
    return 'failed';
  }
}
