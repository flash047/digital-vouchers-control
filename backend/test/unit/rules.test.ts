import { describe, expect, it } from 'vitest';
import { checkAnomalies, CheckInput, counterWarnings, KnownState, redeemRefused, REOPENABLE, watchAnomalies } from '../../src/rules';

const at = new Date('2026-12-04T10:00:00Z');
const hoursAgo = (h: number) => new Date(at.getTime() - h * 3600000);
const check = (extra: Partial<CheckInput> = {}): CheckInput => ({
  reference: '94020000000000000001', result: 'VALID', at, storeId: 'A', storeName: 'Magasin A', userId: 'u1', userName: 'Awa',
  closureAt: null, closureShop: null, previous: [], unknownLastHour: 0, ...extra,
});
const kinds = (input: CheckInput) => checkAnomalies(input).map((anomaly) => `${anomaly.kind}:${anomaly.severity}`);

describe('anomalies à la vérification', () => {
  it('une vérification normale ne lève rien', () => {
    expect(kinds(check())).toEqual([]);
  });

  it('bon déjà utilisé ou désactivé présenté : alerte grave', () => {
    expect(kinds(check({ result: 'USED', closureAt: hoursAgo(30), closureShop: '1024' }))).toEqual(['REUSE_ATTEMPT:HIGH']);
    expect(kinds(check({ result: 'DEACTIVATED', closureAt: hoursAgo(30), closureShop: 'LOY' }))).toEqual(['BLOCKED_PRESENTED:HIGH']);
  });

  it('bon utilisable vérifié dans plusieurs magasins ou plusieurs fois : aucune alerte', () => {
    const elsewhere = [{ at: hoursAgo(3), storeId: 'B', storeName: 'Magasin B', result: 'VALID' as const }, { at: hoursAgo(2), storeId: 'C', storeName: 'Magasin C', result: 'VALID' as const }];
    expect(kinds(check({ previous: elsewhere }))).toEqual([]);
    const repeated = [hoursAgo(1), hoursAgo(2), hoursAgo(3)].map((date) => ({ at: date, storeId: 'A', storeName: 'Magasin A', result: 'VALID' as const }));
    expect(kinds(check({ previous: repeated }))).toEqual([]);
  });

  it('série de références inconnues saisies par un même compte', () => {
    expect(kinds(check({ result: 'UNKNOWN', unknownLastHour: 3 }))).toEqual([]);
    const [anomaly] = checkAnomalies(check({ result: 'UNKNOWN', unknownLastHour: 4 }));
    expect(anomaly).toMatchObject({ kind: 'UNKNOWN_BURST', subject: 'user:u1', fingerprint: 'unknown-burst|2026-12-04' });
  });

  it('référence en double chez ASTEN', () => {
    expect(kinds(check({ result: 'AMBIGUOUS' }))).toEqual(['DUPLICATE_REFERENCE:MEDIUM']);
  });
});

describe('avertissements au comptoir', () => {
  it('bon utilisable : aucun avertissement, même vérifié dans un autre magasin', () => {
    expect(counterWarnings({ result: 'VALID', storeId: 'A', now: at, previous: [{ at: hoursAgo(2), storeId: 'B', storeName: 'Magasin B', result: 'VALID' }] })).toEqual({ warnings: [], caution: false });
  });
  it('bon non utilisable déjà vérifié ailleurs : simple information', () => {
    const { warnings, caution } = counterWarnings({ result: 'USED', storeId: 'A', now: at, previous: [{ at: hoursAgo(2), storeId: 'B', storeName: 'Magasin B', result: 'VALID' }] });
    expect(caution).toBe(false);
    expect(warnings[0]).toMatch(/^Ce bon a déjà été vérifié au magasin Magasin B/);
  });
});

const known = (extra: Partial<KnownState> = {}): KnownState => ({
  reference: 'R1', firstUseAt: null, firstUseShop: null, initialExpiresAt: new Date('2027-01-01T00:00:00Z'),
  lastValidCheckAt: null, lastValidCheckStore: null, ...extra,
});
const used = (date: Date, shop = '1024') => ({ usage: { state: 'used' as const, at: date, shop }, expiresAt: new Date('2027-01-01T00:00:00Z') });
const active = { usage: { state: 'active' as const, at: null, shop: null }, expiresAt: new Date('2027-01-01T00:00:00Z') };
const watch = (k: KnownState, o: Parameters<typeof watchAnomalies>[1]) => watchAnomalies(k, o).map((anomaly) => anomaly.kind);

describe('surveillance des bons vérifiés', () => {
  it('vérifié utilisable puis utilisé en caisse ASTEN (brûlé ou non, ici ou ailleurs) : aucune alerte', () => {
    expect(watch(known({ lastValidCheckAt: hoursAgo(5), lastValidCheckStore: 'Magasin A' }), used(hoursAgo(1)))).toEqual([]);
    const k = known({ lastValidCheckAt: hoursAgo(5), lastValidCheckStore: 'Magasin A', lastValidCheckShop: '2001' });
    expect(watch(k, used(hoursAgo(1), '2001'))).toEqual([]);
    expect(watch(k, used(hoursAgo(1), '2002'))).toEqual([]);
  });

  it('bon utilisé rouvert, clôturé autrement ou disparu chez ASTEN', () => {
    const k = known({ firstUseAt: hoursAgo(10), firstUseShop: '1024' });
    expect(watch(k, used(hoursAgo(10)))).toEqual([]);
    expect(watch(k, used(new Date(hoursAgo(10).getTime() + 500)))).toEqual([]); // tolérance d'une seconde
    expect(watch(k, active)).toEqual(['USED_NP_REOPENED']);
    expect(watch(k, used(hoursAgo(1), '1030'))).toEqual(['USED_NP_CHANGED']);
    expect(watch(k, null)).toEqual(['USED_NP_CHANGED']);
  });

  it('date de fin modifiée, utilisation après la date de fin', () => {
    expect(watch(known(), { ...active, expiresAt: new Date('2027-06-01T00:00:00Z') })).toEqual(['EXPIRY_CHANGED']);
    expect(watch(known(), { ...active, expiresAt: null })).toEqual(['EXPIRY_CHANGED']);
    const late = new Date('2027-01-05T00:00:00Z');
    expect(watch(known(), used(late))).toEqual(['USED_AFTER_EXPIRY']);
  });
});

describe('bon non autorisé et brûlage', () => {
  it('bon présenté hors de ses magasins : alerte grave, qui réapparaît après classement', () => {
    const [anomaly] = checkAnomalies(check({ result: 'NOT_ALLOWED_HERE', storeCode: '2002', shops: ['2001'] }));
    expect(anomaly).toMatchObject({ kind: 'NOT_ALLOWED_PRESENTED', severity: 'HIGH', fingerprint: 'not-allowed|A' });
    expect(anomaly.detail).toMatch(/réservé aux magasins 2001.*code 2002/);
    expect(REOPENABLE.has('NOT_ALLOWED_PRESENTED')).toBe(true);
  });

  it('tentative de brûler un bon non utilisable : alerte grave', () => {
    const draft = redeemRefused({
      reference: 'R1', result: 'NOT_ALLOWED_HERE', message: 'Ce bon n’est pas valable dans ce magasin.', at, storeId: 'A', storeName: 'Magasin A',
      storeCode: '2002', userId: 'u1', userName: 'Awa', shops: ['2001'],
    });
    expect(draft).toMatchObject({ kind: 'REDEEM_REFUSED', severity: 'HIGH', fingerprint: 'redeem-refused|A|NOT_ALLOWED_HERE' });
    expect(draft.detail).toMatch(/n’a pas été clôturé/);
  });
});
