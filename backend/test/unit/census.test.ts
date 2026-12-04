import { describe, expect, it, vi } from 'vitest';
import { CensusCache, splitCounts, takeCensus } from '../../src/census';

describe('recensement des bons chez ASTEN', () => {
  it('répartit le total par état', () => {
    expect(splitCounts({ total: 100, open: 60, deactivated: 5, expiredOpen: 8, notYetOpen: 2 }))
      .toEqual({ total: 100, valid: 50, used: 35, deactivated: 5, expired: 8, notYetValid: 2 });
  });

  it('interroge ASTEN avec les bons filtres et additionne les types acceptés', async () => {
    const now = new Date('2026-12-04T10:00:00.500Z');
    const calls: Record<string, string>[] = [];
    const count = async (filters: Record<string, string>) => {
      calls.push(filters);
      const n = filters.np_type === '4' ? 1 : 0; // le type 2 compte moitié moins
      if (filters.expiration_date_1) return 3 - n;
      if (filters.available_date_0) return 1;
      if (filters.closure_shop) return 2;
      if (filters.closed === 'false') return 20 - 10 * (1 - n);
      return 40 - 20 * (1 - n);
    };
    const census = await takeCensus(count, [4, 2], 'LOY', now);
    expect(calls).toContainEqual({ np_type: '4', is_deleted: 'false', closed: 'true', closure_shop: 'LOY' });
    expect(calls).toContainEqual({ np_type: '4', is_deleted: 'false', closed: 'false', expiration_date_1: '2026-12-04T10:00:00' });
    expect(census.notYetUnknown).toBe(false);
    expect(census.byType.map((t) => [t.npType, t.total, t.valid, t.used])).toEqual([[4, 40, 17, 18], [2, 20, 6, 8]]);
    expect(census.total).toBe(60);
    expect(census.total).toBe(census.valid + census.used + census.deactivated + census.expired + census.notYetValid);
  });

  it('filtre available_date ignoré par ASTEN (recette) : pas encore disponibles « non comptés »', async () => {
    const count = async (filters: Record<string, string>) => {
      if (filters.closure_shop) return 1315;
      if (filters.expiration_date_1) return 0;
      if (filters.closed === 'false') return 16278; // available_date_0 ignoré : même nombre que les non clôturés
      return 17633;
    };
    const census = await takeCensus(count, [4], 'LOY');
    expect(census).toMatchObject({ total: 17633, valid: 16278, used: 40, deactivated: 1315, expired: 0, notYetValid: 0, notYetUnknown: true });
  });

  it('cache : une seule lecture dans la durée de vie ; en cas d’échec, garde le dernier résultat', async () => {
    const census = { at: new Date(), byType: [], total: 1, valid: 1, used: 0, deactivated: 0, expired: 0, notYetValid: 0, notYetUnknown: false };
    const load = vi.fn().mockResolvedValueOnce(census).mockRejectedValueOnce(new Error('ASTEN injoignable'));
    const cache = new CensusCache(load, 60000);
    expect((await cache.get()).census).toBe(census);
    expect((await cache.get()).census).toBe(census);
    expect(load).toHaveBeenCalledTimes(1);
    const forced = await cache.get(true);
    expect(forced).toEqual({ census, error: 'ASTEN injoignable' });
  });
});
