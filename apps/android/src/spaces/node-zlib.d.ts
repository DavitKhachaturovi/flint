/** For the tests only: the phone's own is native (`modules/flint-files`). */
declare module 'node:zlib' {
  export function deflateRawSync(data: Uint8Array): Uint8Array;
  export function inflateRawSync(
    data: Uint8Array,
    options: { maxOutputLength: number },
  ): Uint8Array;
}
