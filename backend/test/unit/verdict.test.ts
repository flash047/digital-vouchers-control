import { describe, expect, it } from 'vitest';
import type { Np } from '../../src/rpos/np';
import { npUsage, observationFingerprint } from '../../src/rpos/np';
import { computeVerdict, maskReference, normalizeReference, normalizeTicket } from '../../src/verdict';

const now = new Date('2026-12-04T10:00:00Z');
const context = { storeCode: '2001', acceptedTypes: [4], deactivationShop: 'LOY', now };

const np = (extra: Partial<Np> = {}): Np => ({
  id: 'np-1', reference: '94020000000000000001', np_type: { display_name: 'bon achat', value: 4 }, original_amount: '15000.00',
  amount_type: { display_name: 'montant en argent', value: 0 }, available_date: '2026-11-01T00:00:00.000000',
  expiration_date: '2027-11-01T00:00:00.000000', closure_date: null, closure_shop: null, available_shops: null, deleted_at: 0, ...extra,
});

describe('verdict d’une vérification', () => {
  it('bon utilisable : montant, fin de validité', () => {
    const verdict = computeVerdict([np()], context);
    expect(verdict).toMatchObject({ result: 'VALID', acceptable: true, np: { amount: 15000, typeLabel: 'bon d’achat', shops: [] } });
    expect(verdict.np?.expiresAt?.toISOString()).toBe('2027-11-01T00:00:00.000Z');
  });

  it('bon déjà utilisé en caisse (date et magasin)', () => {
    const verdict = computeVerdict([np({ closure_date: '2026-12-01T09:15:00', closure_shop: '1024' })], context);
    expect(verdict).toMatchObject({ result: 'USED', acceptable: false, np: { closureShop: '1024' } });
    expect(verdict.message).toMatch(/déjà utilisé.*1024/);
  });

  it('bon désactivé (clôture « LOY »)', () => {
    expect(computeVerdict([np({ closure_date: '2026-12-01T09:15:00', closure_shop: 'LOY' })], context).result).toBe('DEACTIVATED');
  });

  it('pas encore utilisable, expiré', () => {
    expect(computeVerdict([np({ available_date: '2026-12-10T00:00:00' })], context).result).toBe('NOT_YET_VALID');
    expect(computeVerdict([np({ expiration_date: '2026-12-01T00:00:00' })], context).result).toBe('EXPIRED');
  });

  it('magasins autorisés comparés en texte, comme la caisse', () => {
    expect(computeVerdict([np({ available_shops: ['1023', '1024'] })], context).result).toBe('NOT_ALLOWED_HERE');
    expect(computeVerdict([np({ available_shops: ['2001'] })], context).result).toBe('VALID');
    expect(computeVerdict([np({ available_shops: [2001] })], context).result).toBe('VALID');
    // Magasin sans code ASTEN : la restriction ne peut pas être contrôlée.
    expect(computeVerdict([np({ available_shops: ['1023'] })], { ...context, storeCode: null }).result).toBe('VALID');
  });

  it('l’utilisation prime sur l’expiration (même ordre que la caisse)', () => {
    expect(computeVerdict([np({ closure_date: '2026-11-15T00:00:00', closure_shop: '1024', expiration_date: '2026-12-01T00:00:00' })], context).result).toBe('USED');
  });

  it('référence inconnue, autre moyen de paiement, doublon, NP supprimé', () => {
    expect(computeVerdict([], context).result).toBe('UNKNOWN');
    const avoir = computeVerdict([np({ np_type: 1 })], context);
    expect(avoir.result).toBe('UNKNOWN');
    expect(avoir.message).toMatch(/avoir/);
    expect(computeVerdict([np(), np({ id: 'np-2' })], context).result).toBe('AMBIGUOUS');
    expect(computeVerdict([np({ deleted_at: 1700000000 })], context).result).toBe('UNKNOWN');
  });

  it('normalise les références saisies ou scannées', () => {
    expect(normalizeReference(' 9402 0000 0000 0000 0001 ')).toBe('94020000000000000001');
    expect(normalizeReference('ba-000042-003')).toBe('BA-000042-003');
    expect(normalizeReference('12')).toBeNull();
    expect(normalizeReference('94<script>')).toBeNull();
  });
});

describe('état d’un NP', () => {
  it('traduit la clôture en état et en empreinte', () => {
    expect(npUsage({ closure_date: null })).toEqual({ state: 'active', at: null, shop: null });
    const used = npUsage({ closure_date: '2026-12-03T09:15:00', closure_shop: '1023' });
    expect(used.state).toBe('used');
    expect(observationFingerprint(used, new Date('2027-01-01T00:00:00Z'))).toBe('used|2026-12-03T09:15:00.000Z|1023|2027-01-01T00:00:00.000Z');
    expect(observationFingerprint(null)).toBe('missing|||');
  });
});

describe('numéro de ticket de caisse (obligatoire pour brûler)', () => {
  it('accepte les formats usuels, retire les espaces superflus', () => {
    expect(normalizeTicket('  000123  ')).toBe('000123');
    expect(normalizeTicket('C2-0045 / 789')).toBe('C2-0045 / 789');
    expect(normalizeTicket('T.2026.15')).toBe('T.2026.15');
  });
  it('refuse vide, trop long ou caractères inattendus', () => {
    for (const bad of ['', '   ', '-123', 'x'.repeat(41), '12<script>', undefined, 42]) expect(normalizeTicket(bad)).toBeNull();
  });
});

describe('référence masquée pour les hôtesses', () => {
  it('4 premiers et 4 derniers caractères visibles, façon carte bancaire', () => {
    expect(maskReference('94020588147698140203')).toBe(`9402${'•'.repeat(12)}0203`);
    expect(maskReference('ABCDEFGH')).toBe('••••••GH'); // au plus un tiers visible
    expect(maskReference('AB12CD')).toBe('••••CD');
    expect(maskReference('123')).toBe('••3');
    expect(maskReference('12')).toBe('••');
  });
});
