import { describe, expect, it } from 'vitest';
import { parseCsv, parseRole, planStores, planUsers, type ExistingStore } from '../../src/imports';

const stores: ExistingStore[] = [
  { id: 's1', name: 'Cocody', code: '101', city: 'Abidjan', active: true, checkoutType: 'OTHER' },
  { id: 's2', name: 'Plateau', code: null, city: null, active: true, checkoutType: 'OTHER' },
  { id: 's3', name: 'Fermé', code: '999', city: null, active: false },
];

describe('lecture CSV', () => {
  it('détecte le point-virgule d’Excel, les guillemets, le BOM et les fins de ligne Windows', () => {
    const text = String.fromCharCode(0xfeff) + 'Nom;Code ASTEN;Ville\r\n"Marcory; Zone 4";102;"Abidjan ""Sud"""\r\n\r\nYopougon;103;\r\n';
    expect(parseCsv(text)).toEqual([['Nom', 'Code ASTEN', 'Ville'], ['Marcory; Zone 4', '102', 'Abidjan "Sud"'], ['Yopougon', '103', '']]);
  });

  it('accepte la virgule', () => {
    expect(parseCsv('a,b\n1,2')).toEqual([['a', 'b'], ['1', '2']]);
  });

  it('comprend les rôles en clair', () => {
    expect(['Hôtesse', 'HOSTESS', 'raf', 'Superviseur', 'Administrateur', 'chef'].map(parseRole))
      .toEqual(['HOSTESS', 'HOSTESS', 'RAF', 'SUPERVISOR', 'ADMIN', null]);
  });
});

describe('import des magasins', () => {
  it('crée, met à jour ou laisse inchangé ; signale doublons et codes invalides', () => {
    const lines = planStores([
      'nom;code;ville',
      'Marcory;102;Abidjan', //        nouveau
      'Cocody Angré;101;Abidjan', //   même code : renommage
      'Plateau;104;', //                même nom, code ajouté
      'Cocody Angré;105;', //           nom en double dans le fichier
      'Treichville;1 0 6;', //          code invalide
      'Plateau Bis;101;', //            code en double dans le fichier
    ].join('\n'), stores);
    expect(lines.map((l) => [l.line, l.action])).toEqual([[2, 'create'], [3, 'update'], [4, 'update'], [5, 'error'], [6, 'error'], [7, 'error']]);
    expect(lines[2]).toMatchObject({ storeId: 's2', code: '104' });
    expect(lines[3].errors[0]).toMatch(/ligne 3/);
    expect(planStores('Nom;Code\nCocody;101', stores)[0].action).toBe('unchanged');
  });

  it('refuse un nom déjà pris par un magasin d’un autre code', () => {
    expect(planStores('Nom;Code\nCocody;200', stores)[0].errors[0]).toMatch(/code 101/);
  });

  it('type de caisse : ASTEN ou Autre (Autre par défaut), valeur inconnue refusée', () => {
    const lines = planStores('Nom;Code;Type de caisse\nMarcory;102;ASTEN\nYopougon;103;\nPlateau;;Autre\nBingerville;104;Cyrus', stores);
    expect(lines.map((l) => [l.action, l.checkoutType])).toEqual([['create', 'ASTEN'], ['create', 'OTHER'], ['unchanged', 'OTHER'], ['error', null]]);
    expect(lines[3].errors[0]).toMatch(/Type de caisse/);
    expect(planStores('Nom;Code;Caisse\nCocody;101;ASTEN', stores)[0]).toMatchObject({ action: 'update', checkoutType: 'ASTEN' });
  });

  it('code à zéro initial écrit ="035" par le modèle : gardé tel quel', () => {
    expect(planStores('Nom;Code ASTEN\nMagasin 035;="035"', stores)[0]).toMatchObject({ action: 'create', code: '035' });
  });

  it('exige la colonne du nom', () => {
    expect(() => planStores('code;ville\n1;x', stores)).toThrow(/Colonne/);
  });
});

describe('import des comptes', () => {
  const header = 'E-mail;Nom complet;Rôle;Magasin';
  it('rattache par code ASTEN ou par nom et vérifie les règles des rôles', () => {
    const lines = planUsers([
      header,
      'Awa@Prosuma.ci;Awa Koné;Hôtesse;101',
      'raf.plateau@prosuma.ci;Jean Kouassi;RAF;plateau',
      'sup@prosuma.ci;Marie Yao;Superviseur;',
      'deja@prosuma.ci;Déjà Là;Hôtesse;101',
      'h2@prosuma.ci;Sans Magasin;Hôtesse;',
      'h3@prosuma.ci;Magasin Fermé;Hôtesse;999',
      'h4@prosuma.ci;Inconnu;Hôtesse;777',
      'awa@prosuma.ci;Doublon;Hôtesse;101',
      'pas-un-email;X Y;Chef;101',
    ].join('\n'), stores, new Set(['deja@prosuma.ci']));
    expect(lines.map((l) => l.action)).toEqual(['create', 'create', 'create', 'existing', 'error', 'error', 'error', 'error', 'error']);
    expect(lines[0]).toMatchObject({ email: 'awa@prosuma.ci', role: 'HOSTESS', storeId: 's1' });
    expect(lines[1]).toMatchObject({ role: 'RAF', storeId: 's2' });
    expect(lines[2]).toMatchObject({ role: 'SUPERVISOR', storeId: null });
    expect(lines[4].errors[0]).toMatch(/rattachée/);
    expect(lines[5].errors[0]).toMatch(/désactivé/);
    expect(lines[6].errors[0]).toMatch(/introuvable/);
    expect(lines[7].errors[0]).toMatch(/ligne 2/);
    expect(lines[8].errors).toHaveLength(2);
  });
});
