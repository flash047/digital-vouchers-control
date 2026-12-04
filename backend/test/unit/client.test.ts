import { afterEach, describe, expect, it, vi } from 'vitest';
import { AstenClient, choiceValue } from '../../src/rpos/client';
import { parseRposDate } from '../../src/rpos/np';

afterEach(() => vi.unstubAllGlobals());

describe('client RPOS', () => {
  it('lit toutes les pages au format de la recette (next_page = numéro)', async () => {
    const pages: Record<string, unknown> = {
      1: { next_page: 2, previous_page: null, current_page: 1, final_page: 2, page_size: 1, count: 2, results: [{ reference: 'A' }] },
      2: { next_page: null, previous_page: 1, current_page: 2, final_page: 2, page_size: 1, count: 2, results: [{ reference: 'B' }] },
    };
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: URL) => {
      calls.push(url.toString());
      return new Response(JSON.stringify(pages[url.searchParams.get('page') ?? '1']), { status: 200 });
    }));
    const client = new AstenClient({ baseUrl: 'https://rpos.example.test', token: 't', timeoutMs: 1000 });
    const nps = await client.npsByReference(['A', 'B']);
    expect(nps.map((np) => np.reference)).toEqual(['A', 'B']);
    expect(calls[0]).toContain('/api_loy/np/?reference__in=A%2CB&page_size=500');
    expect(calls[1]).toContain('page=2');
  });

  it('accepte aussi une liste simple', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify([{ reference: 'A' }]), { status: 200 })));
    const client = new AstenClient({ baseUrl: 'https://rpos.example.test', token: 't', timeoutMs: 1000, npPath: 'api/np' });
    expect((await client.findByReference('A')).length).toBe(1);
  });

  it('lit les choix et les dates RPOS', () => {
    expect(choiceValue({ display_name: 'bon achat', value: 4 })).toBe(4);
    expect(choiceValue(4)).toBe(4);
    expect(choiceValue(null)).toBeNull();
    expect(parseRposDate('2026-08-13T10:00:00.123456')?.toISOString()).toBe('2026-08-13T10:00:00.123Z');
    expect(parseRposDate('2026-08-13T10:00:00+01:00')?.toISOString()).toBe('2026-08-13T09:00:00.000Z');
    expect(parseRposDate('2026-08-13')?.toISOString()).toBe('2026-08-13T00:00:00.000Z');
    expect(parseRposDate(null)).toBeNull();
  });
});

describe('synchronisation incrémentale', () => {
  it('demande les NP modifiés depuis une date (updated_at_0, UTC sans fuseau)', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: URL) => {
      calls.push(url.toString());
      return new Response(JSON.stringify({ next_page: null, count: 1, results: [{ reference: 'R' }] }), { status: 200 });
    }));
    const client = new AstenClient({ baseUrl: 'https://rpos.example.test', token: 't', timeoutMs: 1000 });
    const nps = await client.npsUpdatedSince(new Date('2026-12-03T10:15:30.456Z'), 4);
    expect(nps).toHaveLength(1);
    expect(calls[0]).toContain('/api_loy/np/?np_type=4&updated_at_0=2026-12-03T10%3A15%3A30&page_size=500');
  });
});

describe('sécurité du client', () => {
  it('ne suit jamais un lien de pagination vers un autre serveur', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: URL) => {
      calls.push(url.toString());
      const body = calls.length === 1
        ? { next: 'https://pirate.example.test/api_loy/np/?page=2', results: [{ reference: 'A' }] }
        : { next: null, results: [{ reference: 'B' }] };
      return new Response(JSON.stringify(body), { status: 200 });
    }));
    const client = new AstenClient({ baseUrl: 'https://rpos.example.test', token: 't', timeoutMs: 1000 });
    await client.findByReference('A');
    expect(calls[1]).toMatch(/^https:\/\/rpos\.example\.test\//);
  });

  it('signale un jeton refusé et une erreur RPOS lisible', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ detail: 'Token non valide' }), { status: 401 })));
    const client = new AstenClient({ baseUrl: 'https://rpos.example.test', token: 't', timeoutMs: 1000 });
    await expect(client.findByReference('A')).rejects.toThrow(/ASTEN_TOKEN.*Token non valide/);
  });
});
