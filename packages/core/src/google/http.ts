/**
 * What the Drive client needs of the platform's `fetch` (docs/05 §2: core has no DOM and no Node):
 * the desktop's session, the phone's own, and the tests' fit it.
 */
export interface HttpRequest {
  readonly method?: string;
  readonly headers?: Record<string, string>;
  readonly body?: string | Uint8Array<ArrayBuffer>;
}

export interface HttpResponse {
  readonly ok: boolean;
  readonly status: number;
  readonly headers: { get(name: string): string | null };
  text(): Promise<string>;
  json(): Promise<unknown>;
  arrayBuffer(): Promise<ArrayBuffer>;
  /** The platform's stream of it, where it has one (`bytesOf`). */
  readonly body?: unknown;
}

/** What `bytesOf` needs of a stream: a `ReadableStream` fits it. */
interface Pieces {
  getReader(): {
    read(): Promise<{ readonly done: boolean; readonly value?: Uint8Array | undefined }>;
  };
}

const hasPieces = (body: unknown): body is Pieces =>
  typeof (body as Pieces | null | undefined)?.getReader === 'function';

/** Told how many bytes of a file have come (D-224 Q3: Get now shows how far it is). */
export type OnBytes = (bytes: number) => void;

/** A response's content, whole. */
export async function bytesOf(response: HttpResponse, onBytes?: OnBytes): Promise<Uint8Array> {
  const { body } = response;
  if (!onBytes || !hasPieces(body)) return new Uint8Array(await response.arrayBuffer());
  const reader = body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (value) {
      parts.push(value);
      size += value.length;
      onBytes(size);
    }
    if (done) break;
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

export type HttpFetch = (url: string, init?: HttpRequest) => Promise<HttpResponse>;
