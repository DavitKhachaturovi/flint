import { describe, expect, it } from 'vitest';
import { bytesOf, type HttpResponse } from './http.js';

const whole = new Uint8Array([1, 2, 3, 4, 5, 6]);
const response = (parts: readonly Uint8Array[] | null): HttpResponse => {
  const left = [...(parts ?? [])];
  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    text: () => Promise.reject(new Error('not asked')),
    json: () => Promise.reject(new Error('not asked')),
    arrayBuffer: () => Promise.resolve(whole.buffer.slice(0)),
    ...(parts && {
      body: {
        getReader: () => ({
          read: () => {
            const value = left.shift();
            return Promise.resolve(value ? { done: false, value } : { done: true });
          },
        }),
      },
    }),
  };
};

describe('a download that says how far it is (D-224 Q3)', () => {
  it('is the same content in pieces, told after each', async () => {
    const seen: number[] = [];
    const parts = [whole.slice(0, 2), whole.slice(2, 5), whole.slice(5)];
    expect(await bytesOf(response(parts), (bytes) => seen.push(bytes))).toEqual(whole);
    expect(seen).toEqual([2, 5, 6]);
  });

  it('is read whole where nobody asks, or the platform has no pieces', async () => {
    expect(await bytesOf(response([whole]))).toEqual(whole);
    const seen: number[] = [];
    expect(await bytesOf(response(null), (bytes) => seen.push(bytes))).toEqual(whole);
    expect(seen).toEqual([]);
  });
});
