import { describe, it, expect, vi, afterEach } from 'vitest';
import { fromGoogle } from '../src/lib/books';

afterEach(() => vi.unstubAllGlobals());
const stub = () => { const f = vi.fn(async () => new Response('{}')); vi.stubGlobal('fetch', f); return f; };

describe('Google Books APIキー', () => {
  it('キーはヘッダーで送り、URLに載せない', async () => {
    const f = stub();
    await fromGoogle('9784003101018', [], 'k-123');
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).not.toContain('k-123');
    expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe('k-123');
  });
  it('未設定ならヘッダーを付けない', async () => {
    const f = stub();
    await fromGoogle('9784003101018');
    const [, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.headers).not.toHaveProperty('x-goog-api-key');
  });
});
