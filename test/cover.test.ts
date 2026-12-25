import { describe, it, expect, vi, afterEach } from 'vitest';
import { fetchCover } from '../src/lib/books';

afterEach(() => vi.unstubAllGlobals());
const respond = (status: number) => vi.stubGlobal('fetch', vi.fn(async () => new Response('error', { status, headers: { 'content-type': 'text/html' } })));

describe('書影の失敗判定', () => {
  it.each([404, 410])('%i は恒久的な失敗', async (s) => {
    respond(s);
    expect(await fetchCover('https://cover.openbd.jp/9784003101018.jpg')).toEqual({ ok: false, permanent: true });
  });
  it.each([403, 429, 500, 503])('%i は一時的な失敗(記録しない)', async (s) => {
    respond(s);
    expect(await fetchCover('https://cover.openbd.jp/9784003101018.jpg')).toEqual({ ok: false, permanent: false });
  });
});
