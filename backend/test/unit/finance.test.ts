import { describe, expect, it } from 'vitest';
import { BurnRow, parsePeriod, previousPeriod, renderReport, summarize, variation } from '../../src/finance';

const now = new Date('2026-12-15T10:00:00Z');
const burn = (n: number, extra: Partial<BurnRow> = {}): BurnRow => ({
  id: BigInt(n), reference: `9402${String(n).padStart(16, '0')}`, ticketNumber: `T-${n}`, closureAt: new Date('2026-12-02T09:30:00Z'), amount: 10000, amountType: 0,
  userId: 'u1', userName: 'Awa Koné', storeId: 's1', storeName: 'Magasin démo Cocody', storeCode: '2001', ...extra,
});

describe('période', () => {
  it('par défaut : du 1er du mois à aujourd’hui ; fin incluse', () => {
    const period = parsePeriod(undefined, undefined, now);
    expect(period.from.toISOString()).toBe('2026-12-01T00:00:00.000Z');
    expect(period.to.toISOString()).toBe('2026-12-15T00:00:00.000Z');
    expect(period.days).toBe(15);
    expect(parsePeriod('2026-12-03', '2026-12-03', now).days).toBe(1);
  });

  it('période précédente de même durée ; limites', () => {
    const previous = previousPeriod(parsePeriod('2026-12-01', '2026-12-15', now));
    expect([previous.from.toISOString().slice(0, 10), previous.to.toISOString().slice(0, 10)]).toEqual(['2026-11-16', '2026-11-30']);
    expect(() => parsePeriod('2026-12-10', '2026-12-01', now)).toThrow(/précède/);
    expect(() => parsePeriod('2025-01-01', '2026-12-01', now)).toThrow(/limitée/);
  });
});

describe('chiffre d’affaires des bons brûlés', () => {
  it('totaux, par jour, par hôtesse ; les bons en % ou en points sont hors CA', () => {
    const rows = [
      burn(1), burn(2, { amount: 25000 }),
      burn(3, { amount: 5000, userId: 'u2', userName: 'Mariam Traoré', closureAt: new Date('2026-12-03T15:00:00Z') }),
      burn(4, { amount: 10, amountType: 1 }),
    ];
    const summary = summarize(rows, parsePeriod('2026-12-01', '2026-12-03', now));
    expect(summary.totals).toEqual({ amount: 40000, count: 3, average: 13333 });
    expect(summary.daily).toEqual([
      { day: '2026-12-01', count: 0, amount: 0 }, { day: '2026-12-02', count: 2, amount: 35000 }, { day: '2026-12-03', count: 1, amount: 5000 },
    ]);
    expect(summary.byUser.map((u) => [u.name, u.count, u.amount])).toEqual([['Awa Koné', 2, 35000], ['Mariam Traoré', 1, 5000]]);
    expect(summary.otherUnits).toBe(1);
    expect(summarize([], parsePeriod('2026-12-01', '2026-12-01', now)).totals).toEqual({ amount: 0, count: 0, average: 0 });
  });

  it('variation par rapport à la période précédente', () => {
    expect(variation(15000, 10000)).toBe(50);
    expect(variation(5000, 15000)).toBe(-66.7);
    expect(variation(5000, 0)).toBeNull();
  });
});

describe('récapitulatif PDF', () => {
  it('produit un PDF, y compris sur plusieurs pages', async () => {
    const period = parsePeriod('2026-12-01', '2026-12-15', now);
    const items = Array.from({ length: 120 }, (_, i) => burn(i + 1));
    const pdf = await renderReport({
      scope: { name: 'Magasin démo Cocody', code: '2001' }, period, previous: previousPeriod(period), summary: summarize(items, period),
      previousTotals: { amount: 900000, count: 80 }, items, uncertain: [burn(999)], generatedBy: 'Fatou Bamba', generatedAt: now,
    });
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdf.length).toBeGreaterThan(5000);
    expect(pdf.toString('latin1')).toMatch(/\/Count [3-9]/); // plusieurs pages
  });
});
