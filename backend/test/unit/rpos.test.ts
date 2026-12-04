import { describe, expect, it } from 'vitest';
import { applyFilters, exportFields, paginate, present, project, render, RESOURCES, validate } from '../../src/rpos/resources';

const coupon = RESOURCES.coupon;
const at = new Date('2026-12-02T10:00:00Z');

describe('ressources RPOS', () => {
  it('valide une création de coupon et normalise les types', () => {
    const { data, errors } = validate(coupon, { reference: 'BA-1', offer_value: 10000, amount_type: 0, start_date: '2026-12-02T10:00:00Z', training: true }, false);
    expect(errors).toBeUndefined();
    expect(data).toMatchObject({ reference: 'BA-1', offer_value: '10000.00', amount_type: 0, start_date: '2026-12-02T10:00:00.000Z' });
    expect(data).not.toHaveProperty('training');
  });

  it('refuse les valeurs invalides au format DRF', () => {
    const { errors } = validate(coupon, { amount_type: 7, offer_value: 'abc', usage_limit: 1.5 }, false);
    expect(errors).toMatchObject({ amount_type: [expect.any(String)], offer_value: [expect.any(String)], usage_limit: [expect.any(String)] });
    expect(validate(RESOURCES.coupon_operation, {}, false).errors).toMatchObject({
      reference: ['Ce champ est obligatoire.'], date: ['Ce champ est obligatoire.'], operation_type: ['Ce champ est obligatoire.'],
    });
  });

  it('présente un objet complet avec les valeurs par défaut', () => {
    const row = present(coupon, 'abc', { reference: 'BA-1', deleted_at: 0 }, at, at);
    expect(row).toMatchObject({ id: 'abc', reference: 'BA-1', usage_limit: 0, amount_type: 0, training: false, iso_deleted_at: null });
  });

  it('applique les filtres et lookups', () => {
    const rows = [
      present(coupon, '1', { reference: 'BA-1', name: 'Lagune', offer_value: '10000.00' }, at, at),
      present(coupon, '2', { reference: 'BA-2', name: 'Plateau', offer_value: '5000.00' }, at, at),
      present(coupon, '3', { reference: 'BA-3', name: 'Supprimé', deleted_at: 1700000000 }, at, at),
    ];
    const ids = (query: string) => applyFilters(coupon, rows, new URLSearchParams(query)).map((row) => row.id);
    expect(ids('')).toEqual(['1', '2']);
    expect(ids('reference=BA-2')).toEqual(['2']);
    expect(ids('reference__in=BA-1,BA-2')).toEqual(['1', '2']);
    expect(ids('name__icontains=lag')).toEqual(['1']);
    expect(ids('offer_value__gte=6000')).toEqual(['1']);
    expect(ids('is_deleted=true')).toEqual(['3']);
    expect(ids('inconnu=x')).toEqual(['1', '2']);
  });

  it('pagine, projette et exporte les champs', () => {
    const rows = Array.from({ length: 5 }, (_, i) => ({ id: String(i), reference: `R${i}`, name: 'x' }));
    const page = paginate(rows, new URL('http://asten/api/coupon/?page_size=2&page=2'));
    expect(page).toMatchObject({ count: 5, next_page: 3, previous_page: 1, current_page: 2, final_page: 3, page_size: 2 });
    expect(paginate(rows, new URL('http://asten/x/?page_size=10')).next_page).toBeNull();
    expect(page.results.map((row) => row.id)).toEqual(['2', '3']);
    expect(project(rows[0], new URLSearchParams('fields=id,reference'))).toEqual({ id: '0', reference: 'R0' });
    expect(project(rows[0], new URLSearchParams('exclude=name'))).toEqual({ id: '0', reference: 'R0' });
    expect(exportFields(coupon)).toContainEqual(['Valeur offre', 'offer_value']);
  });
});

describe('paiements numérotés (api/np/)', () => {
  const np = RESOURCES.np;

  it('exige référence, type, montant et date d’émission', () => {
    expect(validate(np, {}, false).errors).toMatchObject({
      reference: ['Ce champ est obligatoire.'], np_type: ['Ce champ est obligatoire.'],
      original_amount: ['Ce champ est obligatoire.'], issuing_date: ['Ce champ est obligatoire.'],
    });
    expect(validate(np, { reference: 'BA-1', np_type: 7, original_amount: '1', issuing_date: '2026-12-02' }, false).errors)
      .toMatchObject({ np_type: [expect.any(String)] });
  });

  it('filtre les NP clôturés', () => {
    const rows = [
      present(np, '1', { reference: 'BA-1', np_type: 4, original_amount: '15000.00' }, at, at),
      present(np, '2', { reference: 'BA-2', np_type: 4, original_amount: '5000.00', closure_date: '2026-12-03T09:00:00.000Z' }, at, at),
    ];
    const ids = (query: string) => applyFilters(np, rows, new URLSearchParams(query)).map((row) => row.id);
    expect(ids('closed=true')).toEqual(['2']);
    expect(ids('closed=false')).toEqual(['1']);
    expect(ids('closed_only=true')).toEqual(['2']);
    expect(ids('unclosed_only=true')).toEqual(['1']);
    expect(ids('np_type=4&reference__in=BA-1,BA-2')).toEqual(['1', '2']);
  });

  it('comme la recette : filtres appliqués, filtres ignorés sans erreur, NP supprimés renvoyés sans is_deleted', () => {
    const rows = [
      present(np, '1', { reference: '94020000000000000001', np_type: 4, original_amount: '10000.00', amount_type: 0, closure_shop: null,
        expiration_date: '2027-06-04T00:00:00.000Z', available_date: null, available_shops: ['035', '245'] }, at, at),
      present(np, '2', { reference: '94030000000000000002', np_type: 1, original_amount: '50.00', amount_type: 0, closure_shop: '050',
        closure_date: '2026-10-14T11:47:21.108Z', expiration_date: null, available_shops: [] }, at, at),
      present(np, '3', { reference: '94020000000000000003', np_type: 4, original_amount: '1000.00', deleted_at: 1786694678.942806 }, at, at),
    ];
    const ids = (query: string) => applyFilters(np, rows, new URLSearchParams(query)).map((row) => row.id);
    expect(ids('')).toEqual(['1', '2', '3']);
    expect(ids('is_deleted=false')).toEqual(['1', '2']);
    expect(ids('np_type=4')).toEqual(['1', '3']);
    expect(ids('np_type__in=1,4&closure_shop__in=050,LOY')).toEqual(['2']);
    expect(ids('reference__startswith=9403')).toEqual(['2']);
    expect(ids('expiration_date_0=2026-12-04T00:00:00')).toEqual(['1']); // date vide exclue
    expect(ids('expiration_date_1=2026-12-04T00:00:00')).toEqual([]);
    for (const ignored of ['expiration_date__lt=2026-12-04T00:00:00', 'available_date_0=2030-01-01T00:00:00', 'available_shops=245',
      'amount_type=1', 'original_amount__gte=50000', 'training=true', 'search=9403', 'inconnu=x']) {
      expect(ids(ignored), ignored).toEqual(['1', '2', '3']);
    }
  });

  it('comme la recette : formats renvoyés', () => {
    const active = render(np, present(np, '1', { reference: 'R', np_type: 4, issuing_date: '2026-12-04T00:00:00.000Z', closure_date: '2026-10-14T11:47:21.108Z' }, at, at));
    expect(active).toMatchObject({
      iso_deleted_at: '', extras: {}, np_type: { display_name: 'bon achat', value: 4 },
      issuing_date: '2026-12-04T00:00:00', closure_date: '2026-10-14T11:47:21.108000', created_at: '2026-12-02T10:00:00',
      origin_updated_at: '2026-12-02T10:00:00',
    });
    expect(active).not.toHaveProperty('display_original_amount');
    const deleted = render(np, present(np, '2', { reference: 'R', np_type: 4, deleted_at: 1786694678 }, at, at));
    expect(deleted.iso_deleted_at).toMatch(/^2026-08-14T\d{2}:\d{2}:\d{2}$/);
  });
});
