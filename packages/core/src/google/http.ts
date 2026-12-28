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
}

export type HttpFetch = (url: string, init?: HttpRequest) => Promise<HttpResponse>;
