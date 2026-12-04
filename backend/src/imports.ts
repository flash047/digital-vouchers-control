/**
 * Import en masse des magasins et des comptes depuis un fichier CSV (export Excel « CSV séparateur point-virgule »
 * ou « CSV UTF-8 », virgule ou tabulation acceptées). Déploiement sur un parc de plusieurs dizaines de magasins.
 *
 * Deux temps : aperçu (rien n'est écrit, chaque ligne reçoit une action ou une erreur), puis validation, qui écrit
 * tout ou rien dans une transaction et seulement si l'aperçu ne contient aucune erreur. Les comptes créés reçoivent un
 * mot de passe temporaire, renvoyé une seule fois, à changer à la première connexion. Un compte dont l'e-mail existe
 * déjà n'est pas modifié (ignoré). Un magasin déjà présent (même code ASTEN, sinon même nom) est mis à jour.
 */
import { BadRequestException, Body, ConflictException, Controller, HttpCode, Module, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { CheckoutType, Prisma, Role } from '@prisma/client';
import { IsString, MaxLength } from 'class-validator';
import { publicUser } from './auth';
import { Audit, Roles, storeBound } from './common/http';
import { hashPassword, temporaryPassword } from './common/password';
import { PrismaService } from './prisma.service';

export const MAX_ROWS = 2000;
const BOM = String.fromCharCode(0xfeff); // marque d'ordre des octets ajoutée par Excel

/* ---------- Lecture du CSV ---------- */

/** Découpe un texte CSV (guillemets « " » doublés, retours à la ligne dans les champs, BOM, CRLF). */
export function parseCsv(text: string): string[][] {
  const source = text.startsWith(BOM) ? text.slice(1) : text;
  const firstLine = source.split(/\r?\n/, 1)[0] ?? '';
  const count = (char: string) => firstLine.split(char).length - 1;
  const delimiter = [';', ',', '\t'].reduce((best, char) => count(char) > count(best) ? char : best, ';');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (quoted) {
      if (char === '"' && source[i + 1] === '"') { field += '"'; i++; }
      else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"' && field === '') quoted = true;
    else if (char === delimiter) { row.push(field); field = ''; }
    else if (char === '\n' || char === '\r') {
      if (char === '\r' && source[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += char;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows.map((cells) => cells.map((cell) => cell.trim())).filter((cells) => cells.some(Boolean));
}

/** En-tête comparé sans casse, accents, espaces ni ponctuation : « Code ASTEN » = « code_asten ». */
const key = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]/g, '');

type Columns<K extends string> = Record<K, string[]>;

/** Valeur écrite ="035" (modèle téléchargé, pour qu'Excel garde le zéro initial) : on garde 035. */
const unformula = (value: string) => value.match(/^="(.*)"$/)?.[1] ?? value;

/** Lignes du fichier sous forme d'objets, numérotées comme dans le tableur (ligne 1 = en-tête). */
export function readTable<K extends string>(text: string, columns: Columns<K>, required: NoInfer<K>[]): { line: number; values: Record<K, string> }[] {
  const rows = parseCsv(text);
  if (!rows.length) throw new BadRequestException('Le fichier est vide.');
  const header = rows[0].map(key);
  const index = {} as Record<K, number>;
  for (const name of Object.keys(columns) as K[]) index[name] = header.findIndex((cell) => columns[name].includes(cell));
  const missing = required.filter((name) => index[name] < 0).map((name) => columns[name][0]);
  if (missing.length) throw new BadRequestException(`Colonne(s) manquante(s) dans l’en-tête : ${missing.join(', ')}. Téléchargez le modèle.`);
  if (rows.length - 1 > MAX_ROWS) throw new BadRequestException(`Fichier trop long : ${MAX_ROWS} lignes au maximum par import.`);
  return rows.slice(1).map((cells, i) => {
    const values = {} as Record<K, string>;
    for (const name of Object.keys(columns) as K[]) values[name] = index[name] >= 0 ? unformula((cells[index[name]] ?? '').trim()) : '';
    return { line: i + 2, values };
  });
}

/* ---------- Magasins ---------- */

const storeColumns = { name: ['nom', 'name', 'nommagasin', 'magasin'], code: ['codeasten', 'code', 'idcyrus', 'codemagasin'], city: ['ville', 'city'], checkout: ['typedecaisse', 'caisse', 'typecaisse', 'checkout'] };
const STORE_CODE = /^[A-Za-z0-9_-]{1,20}$/;

export type ExistingStore = { id: string; name: string; code: string | null; city: string | null; active: boolean; checkoutType?: CheckoutType };
export type StoreLine = {
  line: number; name: string; code: string | null; city: string | null; checkoutType: CheckoutType | null;
  action: 'create' | 'update' | 'unchanged' | 'error'; storeId?: string; errors: string[];
};

export function planStores(text: string, existing: ExistingStore[]): StoreLine[] {
  const byCode = new Map(existing.filter((s) => s.code).map((s) => [s.code!.toLowerCase(), s]));
  const byName = new Map(existing.map((s) => [s.name.toLowerCase(), s]));
  const seenNames = new Map<string, number>();
  const seenCodes = new Map<string, number>();
  return readTable(text, storeColumns, ['name']).map(({ line, values }) => {
    const name = values.name.replace(/\s+/g, ' ');
    const code = values.code || null;
    const city = values.city.replace(/\s+/g, ' ') || null;
    const rawCheckout = key(values.checkout);
    const checkoutType: CheckoutType | null = !rawCheckout ? null : rawCheckout === 'asten' ? 'ASTEN' : ['autre', 'other', 'autres'].includes(rawCheckout) ? 'OTHER' : null;
    const errors: string[] = [];
    if (name.length < 2 || name.length > 100) errors.push('Nom du magasin : 2 à 100 caractères.');
    if (code && !STORE_CODE.test(code)) errors.push('Code ASTEN : 1 à 20 caractères (lettres, chiffres, - ou _).');
    if (city && city.length > 80) errors.push('Ville : 80 caractères au maximum.');
    if (rawCheckout && !checkoutType) errors.push(`Type de caisse « ${values.checkout} » inconnu (ASTEN ou Autre).`);
    const dupName = seenNames.get(name.toLowerCase());
    if (dupName) errors.push(`Nom déjà présent ligne ${dupName}.`);
    else seenNames.set(name.toLowerCase(), line);
    if (code) {
      const dupCode = seenCodes.get(code.toLowerCase());
      if (dupCode) errors.push(`Code ASTEN déjà présent ligne ${dupCode}.`);
      else seenCodes.set(code.toLowerCase(), line);
    }
    // Magasin existant : même code ASTEN, sinon même nom (le code peut alors être ajouté s'il manquait).
    let match = code ? byCode.get(code.toLowerCase()) : undefined;
    const sameName = byName.get(name.toLowerCase());
    if (!match && sameName) {
      if (code && sameName.code && sameName.code.toLowerCase() !== code.toLowerCase()) errors.push(`Le nom « ${sameName.name} » est déjà pris par le magasin de code ${sameName.code}.`);
      else match = sameName;
    }
    if (match && sameName && sameName.id !== match.id) errors.push(`Le nom « ${sameName.name} » est déjà pris par un autre magasin.`);
    if (errors.length) return { line, name, code, city, checkoutType, action: 'error', errors };
    if (!match) return { line, name, code, city, checkoutType: checkoutType ?? 'OTHER', action: 'create', errors };
    const changed = match.name !== name || (code !== null && match.code !== code) || (city !== null && match.city !== city) || (checkoutType !== null && match.checkoutType !== checkoutType);
    return { line, name, code: code ?? match.code, city: city ?? match.city, checkoutType: checkoutType ?? match.checkoutType ?? 'OTHER', action: changed ? 'update' : 'unchanged', storeId: match.id, errors };
  });
}

/* ---------- Comptes ---------- */

const userColumns = {
  email: ['email', 'mail', 'adresseemail', 'adressemail', 'courriel'],
  fullName: ['nomcomplet', 'nom', 'nomprenom', 'prenomnom', 'fullname', 'name'],
  role: ['role', 'profil', 'fonction'],
  store: ['magasin', 'codemagasin', 'codeasten', 'store'],
};
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Rôle saisi en clair : « Hôtesse », « RAF », « Superviseur », « Administrateur » (ou le code anglais). */
export function parseRole(raw: string): Role | null {
  const value = key(raw);
  if (['hotesse', 'hostess', 'hotesses', 'caissiere'].includes(value)) return 'HOSTESS';
  if (['raf', 'responsableadministratifetfinancier'].includes(value)) return 'RAF';
  if (['superviseur', 'supervisor', 'superviseuse'].includes(value)) return 'SUPERVISOR';
  if (['admin', 'administrateur', 'administratrice', 'administrator'].includes(value)) return 'ADMIN';
  return null;
}

export type UserLine = {
  line: number; email: string; fullName: string; role: Role | null; storeId: string | null; storeName: string | null;
  action: 'create' | 'existing' | 'error'; errors: string[];
};

export function planUsers(text: string, stores: ExistingStore[], existingEmails: Set<string>): UserLine[] {
  const byCode = new Map(stores.filter((s) => s.code).map((s) => [s.code!.toLowerCase(), s]));
  const byName = new Map(stores.map((s) => [s.name.toLowerCase(), s]));
  const seen = new Map<string, number>();
  return readTable(text, userColumns, ['email', 'fullName', 'role']).map(({ line, values }) => {
    const email = values.email.toLowerCase();
    const fullName = values.fullName.replace(/\s+/g, ' ');
    const role = parseRole(values.role);
    const errors: string[] = [];
    if (!EMAIL.test(email) || email.length > 254) errors.push('Adresse e-mail invalide.');
    if (fullName.length < 2 || fullName.length > 120) errors.push('Nom complet : 2 à 120 caractères.');
    if (!role) errors.push(`Rôle « ${values.role} » inconnu (Hôtesse, RAF, Superviseur ou Administrateur).`);
    const store = values.store ? byCode.get(values.store.toLowerCase()) ?? byName.get(values.store.toLowerCase()) : undefined;
    if (values.store && !store) errors.push(`Magasin « ${values.store} » introuvable (code ASTEN ou nom) : importez d’abord les magasins.`);
    else if (store && !store.active) errors.push(`Le magasin ${store.name} est désactivé.`);
    if (role && storeBound(role) && !values.store) errors.push(role === 'RAF' ? 'Un RAF doit être rattaché à un magasin.' : 'Une hôtesse doit être rattachée à un magasin.');
    const dup = seen.get(email);
    if (email && dup) errors.push(`E-mail déjà présent ligne ${dup}.`);
    else if (email) seen.set(email, line);
    const base = { line, email, fullName, role, storeId: store?.id ?? null, storeName: store?.name ?? null };
    if (errors.length) return { ...base, action: 'error', errors };
    return { ...base, action: existingEmails.has(email) ? 'existing' : 'create', errors };
  });
}

/* ---------- API ---------- */

class CsvDto {
  @IsString() @MaxLength(95000, { message: 'Fichier trop volumineux : découpez-le en plusieurs imports.' })
  csv!: string;
}

const tally = <T extends { action: string }>(lines: T[]) =>
  lines.reduce<Record<string, number>>((acc, line) => ({ ...acc, [line.action]: (acc[line.action] ?? 0) + 1 }), {});

function conflict(error: unknown): never {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
    throw new ConflictException('Des données ont changé pendant l’import (nom, code ou e-mail déjà pris) : relancez l’aperçu.');
  }
  throw error;
}

@ApiTags('Import')
@Controller('imports')
@Roles('ADMIN')
export class ImportsController {
  constructor(private readonly db: PrismaService) {}

  private stores() {
    return this.db.store.findMany({ select: { id: true, name: true, code: true, city: true, active: true, checkoutType: true } });
  }

  private async userPlan(csv: string) {
    const users = await this.db.user.findMany({ select: { email: true } });
    return planUsers(csv, await this.stores(), new Set(users.map((u) => u.email.toLowerCase())));
  }

  @Post('stores/preview')
  @HttpCode(200)
  @Audit('-')
  async previewStores(@Body() dto: CsvDto) {
    const lines = planStores(dto.csv, await this.stores());
    return { lines, summary: tally(lines) };
  }

  @Post('stores')
  @HttpCode(200)
  @Audit('store.import')
  async importStores(@Body() dto: CsvDto) {
    const lines = planStores(dto.csv, await this.stores());
    if (lines.some((line) => line.action === 'error')) throw new BadRequestException('Le fichier contient des erreurs : corrigez-les puis relancez l’aperçu.');
    await this.db.$transaction(async (tx) => {
      for (const line of lines) {
        if (line.action === 'create') await tx.store.create({ data: { name: line.name, code: line.code, city: line.city, checkoutType: line.checkoutType ?? 'OTHER' } });
        if (line.action === 'update') await tx.store.update({ where: { id: line.storeId }, data: { name: line.name, code: line.code, city: line.city, checkoutType: line.checkoutType ?? undefined } });
      }
    }, { timeout: 30000 }).catch(conflict);
    return { lines, summary: tally(lines) };
  }

  @Post('users/preview')
  @HttpCode(200)
  @Audit('-')
  async previewUsers(@Body() dto: CsvDto) {
    const lines = await this.userPlan(dto.csv);
    return { lines, summary: tally(lines) };
  }

  /** Les mots de passe temporaires ne sont renvoyés qu'ici, une seule fois (ils ne sont pas journalisés). */
  @Post('users')
  @HttpCode(200)
  @Audit('user.import')
  async importUsers(@Body() dto: CsvDto) {
    const lines = await this.userPlan(dto.csv);
    if (lines.some((line) => line.action === 'error')) throw new BadRequestException('Le fichier contient des erreurs : corrigez-les puis relancez l’aperçu.');
    const toCreate = lines.filter((line) => line.action === 'create');
    const prepared: { line: UserLine; password: string; hash: string }[] = [];
    for (let i = 0; i < toCreate.length; i += 8) { // scrypt : 8 calculs en parallèle au plus
      prepared.push(...await Promise.all(toCreate.slice(i, i + 8).map(async (line) => {
        const password = temporaryPassword();
        return { line, password, hash: await hashPassword(password) };
      })));
    }
    const created = await this.db.$transaction(async (tx) => {
      const rows = [];
      for (const { line, password, hash } of prepared) {
        const user = await tx.user.create({
          data: { email: line.email, fullName: line.fullName, role: line.role!, storeId: line.storeId, passwordHash: hash, mustChangePassword: true },
          include: { store: true },
        });
        rows.push({ ...publicUser(user), temporaryPassword: password });
      }
      return rows;
    }, { timeout: 60000 }).catch(conflict);
    return { lines, summary: tally(lines), created };
  }
}

@Module({ controllers: [ImportsController] })
export class ImportsModule {}
