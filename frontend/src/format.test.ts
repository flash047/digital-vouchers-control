import { describe, expect, it } from 'vitest';
import { can, currency, resultHeadline, resultTone, spacedReference } from './format';

describe('mise en forme', () => {
  it('montants et références', () => {
    expect(currency(15000).replace(/\s/g, ' ')).toBe('15 000 FCFA');
    expect(currency(null)).toBe('—');
    expect(spacedReference('94020000000000000001')).toBe('9402 0000 0000 0000 0001');
  });

  it('seul un bon utilisable est présenté en vert', () => {
    const green = Object.entries(resultTone).filter(([, tone]) => tone === 'success').map(([result]) => result);
    expect(green).toEqual(['VALID']);
    expect(resultHeadline.USED).toMatch(/^Ne pas accepter/);
  });

  it('droits par rôle : l’hôtesse ne fait que vérifier', () => {
    expect(can({ role: 'HOSTESS' }, 'verify')).toBe(true);
    expect(can({ role: 'HOSTESS' }, 'anomalies')).toBe(false);
    expect(can({ role: 'SUPERVISOR' }, 'anomalies')).toBe(true);
    expect(can({ role: 'SUPERVISOR' }, 'users.manage')).toBe(false);
    expect(can({ role: 'ADMIN' }, 'users.manage')).toBe(true);
    expect(can({ role: 'RAF' }, 'verify')).toBe(true);
    expect(can({ role: 'RAF' }, 'finance')).toBe(true);
    expect(can({ role: 'RAF' }, 'anomalies')).toBe(false);
    expect(can({ role: 'SUPERVISOR' }, 'finance')).toBe(false);
    expect(can(null, 'verify')).toBe(false);
  });
});
