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

  it('même bon utilisable dans deux magasins : il a pu être accepté deux fois', () => {
    const previous = [{ at: hoursAgo(3), storeId: 'B', storeName: 'Magasin B', result: 'VALID' as const }];
    const [anomaly] = checkAnomalies(check({ previous }));
    expect(anomaly).toMatchObject({ kind: 'MULTI_STORE_CHECK', severity: 'HIGH', fingerprint: 'multistore|A,B' });
    expect(anomaly.detail).toMatch(/accepté plusieurs fois/);
  });

  it('deux magasins dont un seul « utilisable » : à surveiller ; hors fenêtre : rien', () => {
    expect(kinds(check({ previous: [{ at: hoursAgo(3), storeId: 'B', storeName: 'B', result: 'EXPIRED' }] }))).toEqual(['MULTI_STORE_CHECK:MEDIUM']);
    expect(kinds(check({ previous: [{ at: hoursAgo(72), storeId: 'B', storeName: 'B', result: 'VALID' }] }))).toEqual([]);
  });

  it('vérifications répétées sur 24 h', () => {
    const previous = [hoursAgo(1), hoursAgo(2)].map((date) => ({ at: date, storeId: 'A', storeName: 'Magasin A', result: 'VALID' as const }));
    expect(kinds(check({ previous }))).toEqual(['REPEATED_CHECK:MEDIUM']);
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
  it('prévient l’hôtesse si le bon a été jugé utilisable dans un autre magasin', () => {
    const { warnings, caution } = counterWarnings({ result: 'VALID', storeId: 'A', now: at, previous: [{ at: hoursAgo(2), storeId: 'B', storeName: 'Magasin B', result: 'VALID' }] });
    expect(caution).toBe(true);
    expect(warnings[0]).toMatch(/^Attention.*Magasin B.*superviseur/);
    expect(counterWarnings({ result: 'VALID', storeId: 'A', now: at, previous: [{ at: hoursAgo(2), storeId: 'A', storeName: 'Magasin A', result: 'VALID' }] })).toEqual({ warnings: [], caution: false });
    expect(counterWarnings({ result: 'USED', storeId: 'A', now: at, previous: [{ at: hoursAgo(2), storeId: 'B', storeName: 'Magasin B', result: 'VALID' }] }).caution).toBe(false);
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
  it('vérifié utilisable sans ASTEN puis utilisé en caisse ASTEN : alerte grave', () => {
    const [anomaly] = watchAnomalies(known({ lastValidCheckAt: hoursAgo(5), lastValidCheckStore: 'Magasin A' }), used(hoursAgo(1)));
    expect(anomaly).toMatchObject({ kind: 'USED_AFTER_CHECK', severity: 'HIGH' });
    expect(anomaly.detail).toMatch(/utilisé deux fois/);
  });

  it('utilisé avant la vérification, ou bien plus tard : rien', () => {
    expect(watch(known({ lastValidCheckAt: hoursAgo(1) }), used(hoursAgo(5)))).toEqual([]);
    expect(watch(known({ lastValidCheckAt: hoursAgo(24 * 40) }), used(hoursAgo(1)))).toEqual([]);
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

  it('bon brûlé par le magasin qui l’a vérifié : pas d’alerte « vérifié puis utilisé » ; brûlé par un autre : alerte', () => {
    const k = known({ lastValidCheckAt: hoursAgo(5), lastValidCheckStore: 'Magasin A', lastValidCheckShop: '2001' });
    expect(watch(k, used(hoursAgo(1), '2001'))).toEqual([]);
    expect(watch(k, used(hoursAgo(1), '2002'))).toEqual(['USED_AFTER_CHECK']);
  });
});
