// Plain fetch tees a streamed request body and keeps all of it (see lib/streamingFetch.ts); these options prevent that.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { fetchWithoutBodyCopy } from '../src/lib/streamingFetch.js';

afterEach(() => vi.unstubAllGlobals());

describe('fetchWithoutBodyCopy', () => {
  it('turns off the repeatable body for a streamed upload and leaves other requests as they are', async () => {
    const seen: any[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_u: unknown, init: unknown) => { seen.push(init); return new Response('ok'); }));
    const stream = new Blob(['x']).stream();
    await fetchWithoutBodyCopy('http://a/', { method: 'POST', body: stream, duplex: 'half' } as RequestInit);
    const json = { method: 'POST', body: '{}' };
    await fetchWithoutBodyCopy('http://a/', json);
    await fetchWithoutBodyCopy('http://a/');
    expect(seen[0]).toEqual({ method: 'POST', body: stream, duplex: 'half', redirect: 'error', window: null });
    expect(seen[1]).toBe(json);
    expect(seen[2]).toBeUndefined();
  });
});
