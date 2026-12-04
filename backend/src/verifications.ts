/**
 * Vérification des bons en magasin (hôtesses, superviseurs) : lecture en direct chez ASTEN, verdict, trace de la
 * vérification, avertissements au comptoir et détection d'anomalies. Fiche d'un bon et actions des superviseurs.
 */
import {
  BadGatewayException, BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, HttpCode, Injectable, Logger, Module,
  NotFoundException, Param, Post, Query, Req, Res,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { CheckResult, Prisma, RedemptionStatus } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import { IsDate, IsEnum, IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';
import type { Response } from 'express';

import { AppRequest, Audit, AuthUser, clientIp, CurrentUser, Page, PageQuery, paging, Roles, storeBound } from './common/http';
import { PrismaService } from './prisma.service';
import { acceptedNpTypes, AstenClient, astenClientFromEnv, deactivationShop } from './rpos/client';
import { AstenError, choiceValue, Np, npUsage } from './rpos/np';
import { checkAnomalies, PastCheck, redeemRefused, redeemUnconfirmed } from './rules';
import { observe, recordAnomaly, ruleSettings } from './tracking';
import { computeVerdict, frDateTime, maskReference, normalizeReference, normalizeTicket, Verdict } from './verdict';

const trim = ({ value }: { value: unknown }) => typeof value === 'string' ? value.trim() : value;

class VerifyDto {
  @IsString() @MaxLength(80)
  reference!: string;
}

class ReasonDto {
  @Transform(trim) @IsString() @MinLength(3, { message: 'Indiquez le motif (3 caractères au moins).' }) @MaxLength(500)
  reason!: string;
}

class VerificationQuery extends PageQuery {
  @IsOptional() @Type(() => Date) @IsDate() from?: Date;
  @IsOptional() @Type(() => Date) @IsDate() to?: Date;
  @IsOptional() @IsUUID() storeId?: string;
  @IsOptional() @IsUUID() userId?: string;
  @IsOptional() @IsEnum(CheckResult) result?: CheckResult;
  @IsOptional() @IsString() @MaxLength(80) q?: string;
}

/** Périmètre d'un utilisateur : son magasin, ou tout le parc (administrateur, superviseur sans magasin). */
export const storeScope = (user: AuthUser): string | undefined => user.role === 'ADMIN' || !user.storeId ? undefined : user.storeId;

/** Brûlage des bons par les comptes rattachés à un magasin (REDEEM_ENABLED=false pour revenir à la lecture seule). */
export const redeemEnabled = () => process.env.REDEEM_ENABLED?.trim() !== 'false';
/** Le RAF contrôle les bons et suit le chiffre d’affaires, il ne les brûle pas (séparation des tâches : le brûlage se fait au comptoir). */
export const canRedeem = (user: AuthUser) => user.role !== 'RAF';
/** Référence renvoyée à l'utilisateur : masquée façon carte bancaire pour une hôtesse, complète pour les autres rôles. */
const shown = (user: Pick<AuthUser, 'role'>, reference: string) => user.role === 'HOSTESS' ? maskReference(reference) : reference;
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);


class RedeemDto {
  @IsString({ message: 'Saisissez le numéro du ticket de caisse avant de brûler le bon.' }) @MaxLength(60)
  ticketNumber!: string;
}

const BOM = String.fromCharCode(0xfeff);
function csvCell(value: unknown): string {
  const text = value === null || value === undefined ? '' : value instanceof Date ? value.toISOString() : String(value);
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return `"${safe.replace(/"/g, '""')}"`;
}

const RESULT_LABEL: Record<CheckResult, string> = {
  VALID: 'Utilisable', USED: 'Déjà utilisé', DEACTIVATED: 'Désactivé', EXPIRED: 'Expiré', NOT_YET_VALID: 'Pas encore utilisable',
  NOT_ALLOWED_HERE: 'Non valable dans ce magasin', UNKNOWN: 'Inconnu', AMBIGUOUS: 'Référence en double', UNAVAILABLE: 'Non confirmé (ASTEN injoignable)',
};

@Injectable()
export class VoucherService {
  private readonly logger = new Logger('Vérifications');
  private client?: AstenClient;

  constructor(private readonly db: PrismaService) {}

  get asten(): AstenClient {
    this.client ??= astenClientFromEnv();
    return this.client;
  }

  async verify(user: AuthUser, rawReference: string, req: AppRequest) {
    const reference = normalizeReference(rawReference);
    if (!reference) throw new BadRequestException('Référence invalide : 4 à 40 caractères, chiffres et lettres uniquement.');
    if (storeBound(user.role) && !user.storeId) throw new ForbiddenException('Votre compte n’est rattaché à aucun magasin.');
    const now = new Date();
    const started = Date.now();
    const settings = ruleSettings();

    let found: Np[] | null = null;
    let failure: string | null = null;
    try {
      found = await this.asten.findByReference(reference);
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
      this.logger.warn({ reference, error: failure }, 'ASTEN injoignable pendant une vérification');
    }

    let verdict: Verdict;
    let lastKnown: { state: string; checkedAt: Date; closureAt: Date | null; expiresAt: Date | null } | null = null;
    if (found) {
      verdict = computeVerdict(found, { storeCode: user.storeCode, acceptedTypes: acceptedNpTypes(), deactivationShop: deactivationShop(), now });
    } else {
      const tracked = await this.db.trackedVoucher.findUnique({ where: { reference } });
      if (tracked) lastKnown = { state: tracked.state, checkedAt: tracked.syncedAt && tracked.syncedAt > tracked.lastCheckedAt ? tracked.syncedAt : tracked.lastCheckedAt, closureAt: tracked.closureAt, expiresAt: tracked.expiresAt };
      verdict = {
        result: 'UNAVAILABLE', acceptable: false,
        message: 'ASTEN ne répond pas : l’état du bon ne peut pas être confirmé. Ne l’acceptez pas sans l’accord de votre superviseur.',
      };
    }

    const previousRows = await this.db.verification.findMany({
      where: { reference, at: { gte: new Date(now.getTime() - Math.max(settings.multiStoreHours, 24) * 3600000) } },
      orderBy: { at: 'desc' }, take: 50, select: { at: true, storeId: true, result: true, store: { select: { name: true } } },
    });
    const previous: PastCheck[] = previousRows.map((row) => ({ at: row.at, storeId: row.storeId, storeName: row.store?.name ?? null, result: row.result }));

    const np = verdict.np;
    const saved = await this.db.verification.create({
      data: {
        at: now, userId: user.id, storeId: user.storeId, reference, result: verdict.result, source: found ? 'asten' : 'cache',
        npId: np?.id ?? null, npType: np?.type ?? null, amount: np?.amount ?? null, amountType: np?.amountType ?? null,
        expiresAt: np?.expiresAt ?? null, availableFrom: np?.availableFrom ?? null, closureAt: np?.closureAt ?? null, closureShop: np?.closureShop ?? null,
        availableShops: np ? (np.shops as Prisma.InputJsonValue) : Prisma.JsonNull,
        message: failure ? `${verdict.message} (${failure})`.slice(0, 500) : verdict.message, durationMs: Date.now() - started, ip: clientIp(req) ?? null,
      },
    });

    // Suivi et anomalies : une erreur ici ne doit jamais empêcher l'hôtesse d'obtenir le verdict.
    try {
      if (found && verdict.result !== 'AMBIGUOUS') {
        const chosen = np ? found.find((item) => item.id === np.id) ?? null : null;
        await observe(this.db, reference, chosen, { source: 'verification', now, settings, check: { storeId: user.storeId, storeName: user.storeName, storeCode: user.storeCode, valid: verdict.result === 'VALID' } });
      }
      const unknownLastHour = verdict.result === 'UNKNOWN'
        ? await this.db.verification.count({ where: { userId: user.id, result: 'UNKNOWN', at: { gte: new Date(now.getTime() - 3600000), lt: now } } })
        : 0;
      const drafts = checkAnomalies({
        reference, result: verdict.result, at: now, storeId: user.storeId, storeName: user.storeName, userId: user.id, userName: user.fullName,
        closureAt: np?.closureAt ?? null, closureShop: np?.closureShop ?? null, previous, unknownLastHour, storeCode: user.storeCode, shops: np?.shops ?? [],
      }, settings);
      for (const draft of drafts) await recordAnomaly(this.db, draft, now, user.storeId);
    } catch (error) {
      this.logger.error({ err: error, reference }, 'Suivi ou détection d’anomalies impossible après une vérification');
    }

    return {
      id: saved.id.toString(), reference: shown(user, reference), checkedAt: now, result: verdict.result, label: RESULT_LABEL[verdict.result],
      // Pas d'avertissement « déjà vérifié ailleurs » : le verdict ASTEN suffit (champs gardés pour l'API).
      acceptable: verdict.acceptable, caution: false, message: verdict.message, warnings: [] as string[], source: saved.source,
      redeemable: verdict.result === 'VALID' && redeemEnabled() && !!user.storeCode && canRedeem(user) && user.storeCheckout === 'OTHER',
      checkout: user.storeCheckout,
      store: user.storeName, np: np ?? null, lastKnown,
    };
  }

  /**
   * Brûle un bon : le relit chez ASTEN, contrôle qu'il est utilisable dans le magasin de l'utilisateur, puis le clôture
   * chez ASTEN (serveur fidélité rLoy, `api_loy/np/`) au nom du magasin, comme le ferait une caisse ASTEN. rLoy rediffuse
   * la clôture aux serveurs des autres magasins : le bon y est refusé. La clôture est confirmée par relecture.
   * Un bon non utilisable ici n'est pas clôturé, et les superviseurs sont alertés.
   */
  async redeem(user: AuthUser, rawReference: string, rawTicket: string, req: AppRequest) {
    if (!redeemEnabled()) throw new ForbiddenException('Le brûlage des bons n’est pas activé dans cette application (REDEEM_ENABLED).');
    const reference = normalizeReference(rawReference);
    if (!reference) throw new BadRequestException('Référence invalide.');
    if (!canRedeem(user)) throw new ForbiddenException('Le RAF vérifie les bons mais ne les brûle pas : le brûlage se fait au comptoir par l’hôtesse.');
    if (!user.storeId || !user.storeCode) throw new ForbiddenException('Seul un compte rattaché à un magasin peut brûler un bon.');
    if (user.storeCheckout !== 'OTHER') throw new ForbiddenException('Ce magasin est équipé d’une caisse ASTEN : le bon se brûle en l’encaissant sur la caisse ASTEN, pas dans l’application.');
    const ticketNumber = normalizeTicket(rawTicket);
    if (!ticketNumber) throw new BadRequestException('Saisissez le numéro du ticket de caisse avant de brûler le bon.');
    const storeId = user.storeId;
    const storeCode = user.storeCode;

    const redemption = await this.lockRedemption(reference, { userId: user.id, storeId, storeCode, reference, ticketNumber, ip: clientIp(req) ?? null });
    const finish = (status: RedemptionStatus, data: Prisma.RedemptionUpdateInput = {}) =>
      this.db.redemption.update({ where: { id: redemption.id }, data: { status, finishedAt: new Date(), ...data } });

    let found: Np[];
    try {
      found = await this.asten.findByReference(reference);
    } catch (error) {
      await finish('FAILED', { message: `ASTEN injoignable avant le brûlage : ${errorText(error)}`.slice(0, 500) });
      throw new BadGatewayException('ASTEN ne répond pas : le bon n’a pas été brûlé. Ne l’acceptez pas sans l’accord de votre superviseur.');
    }
    const now = new Date();
    const verdict = computeVerdict(found, { storeCode, acceptedTypes: acceptedNpTypes(), deactivationShop: deactivationShop(), now });
    const np = verdict.np;
    if (verdict.result !== 'VALID' || !np) {
      await finish('REFUSED', { npId: np?.id ?? null, amount: np?.amount ?? null, amountType: np?.amountType ?? null, message: verdict.message });
      await this.quietly(reference, () => recordAnomaly(this.db, redeemRefused({
        reference, result: verdict.result, message: verdict.message, at: now, storeId, storeName: user.storeName, storeCode,
        userId: user.id, userName: user.fullName, shops: np?.shops ?? [], ticketNumber,
      }), now, storeId));
      throw new ConflictException(`Bon non brûlé. ${verdict.message} Ne l’acceptez pas : votre superviseur est alerté.`);
    }

    // Clôture au nom du magasin, à la seconde (certains serveurs tronquent les millisecondes).
    const closureAt = new Date(Math.floor(Date.now() / 1000) * 1000);
    let sendError: unknown = null;
    try {
      await this.asten.setClosure(np.id, { closure_date: closureAt.toISOString(), closure_shop: storeCode });
    } catch (error) {
      sendError = error;
    }
    // Relecture : la réponse seule ne suffit pas (coupure réseau, clôture concurrente en caisse).
    let reread: Np | null | undefined;
    try {
      reread = (await this.asten.findByReference(reference)).find((item) => item.id === np.id) ?? null;
    } catch {
      reread = undefined;
    }
    const usage = reread ? npUsage(reread, deactivationShop()) : null;
    const confirmed = usage?.state === 'used' && usage.shop === storeCode && !!usage.at && Math.abs(usage.at.getTime() - closureAt.getTime()) <= 1000;

    if (confirmed) {
      await finish('DONE', { npId: np.id, amount: np.amount, amountType: np.amountType, closureAt, message: `Clôturé chez ASTEN au nom du magasin ${storeCode}.` });
      await this.quietly(reference, () => observe(this.db, reference, reread ?? null, {
        source: 'brulage', now: new Date(), check: { storeId, storeName: user.storeName, storeCode, valid: true },
      }));
      this.logger.log({ reference, store: storeCode, ticket: ticketNumber, by: user.email }, 'Bon brûlé');
      return { reference: shown(user, reference), redeemed: true, redeemedAt: closureAt, amount: np.amount, amountType: np.amountType, store: user.storeName, storeCode, ticketNumber };
    }

    // Rien n'a été clôturé : ASTEN a refusé (bon utilisé entre-temps, magasin refusé…) et la relecture montre le bon ouvert.
    if (sendError && usage?.state === 'active') {
      await finish('FAILED', { npId: np.id, amount: np.amount, amountType: np.amountType, message: `ASTEN a refusé la clôture : ${errorText(sendError)}`.slice(0, 500) });
      throw new BadGatewayException(`ASTEN a refusé de brûler ce bon (${errorText(sendError)}). Ne l’acceptez pas sans l’accord de votre superviseur.`);
    }
    // Clôture envoyée mais non confirmée : on ne sait pas. Le superviseur doit contrôler le bon.
    const observed = reread === undefined ? 'ASTEN injoignable' : !usage ? 'NP introuvable'
      : usage.state === 'used' ? `utilisé le ${frDateTime(usage.at)} (magasin ${usage.shop ?? '—'})` : usage.state === 'active' ? 'non utilisé' : 'désactivé';
    await finish('UNCERTAIN', { npId: np.id, amount: np.amount, amountType: np.amountType, closureAt, message: `Clôture non confirmée : ${observed}${sendError ? ` ; ${errorText(sendError)}` : ''}`.slice(0, 500) });
    await this.quietly(reference, () => recordAnomaly(this.db, redeemUnconfirmed({
      reference, at: closureAt, storeName: user.storeName, storeCode, userName: user.fullName, observed, ticketNumber,
    }), new Date(), storeId));
    throw new BadGatewayException('Le brûlage n’a pas pu être confirmé par ASTEN. Ne remettez pas la marchandise : appelez votre superviseur (il est alerté).');
  }

  /**
   * Verrou du brûlage : une seule ligne « en cours » ou « réussie » par bon (index unique partiel). Un brûlage resté
   * « en cours » plus de 2 minutes (arrêt du serveur) est d'abord soldé d'après l'état relu chez ASTEN.
   */
  private async lockRedemption(reference: string, data: Prisma.RedemptionUncheckedCreateInput, retry = true): Promise<{ id: bigint }> {
    try {
      return await this.db.redemption.create({ data, select: { id: true } });
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')) throw error;
    }
    const existing = await this.db.redemption.findFirst({
      where: { reference, status: { in: ['PENDING', 'DONE'] } },
      include: { store: { select: { name: true } }, user: { select: { fullName: true } } },
    });
    if (existing?.status === 'DONE') {
      throw new ConflictException(`Ce bon a déjà été brûlé le ${frDateTime(existing.closureAt ?? existing.startedAt)} au magasin ${existing.store.name} (par ${existing.user.fullName}${existing.ticketNumber ? `, ticket ${existing.ticketNumber}` : ''}). Ne l’acceptez pas.`);
    }
    if (existing && retry && existing.startedAt.getTime() < Date.now() - 120000) {
      await this.settleStale(existing);
      return this.lockRedemption(reference, data, false);
    }
    throw new ConflictException('Ce bon est en train d’être brûlé sur un autre poste. Patientez, puis vérifiez-le de nouveau.');
  }

  private async settleStale(stale: { id: bigint; reference: string; storeCode: string; npId: string | null }) {
    let np: Np | undefined;
    try {
      np = (await this.asten.findByReference(stale.reference)).find((item) => !stale.npId || item.id === stale.npId);
    } catch (error) {
      throw new BadGatewayException(`ASTEN ne répond pas : impossible de solder un brûlage interrompu (${errorText(error)}).`);
    }
    const usage = np ? npUsage(np, deactivationShop()) : null;
    const done = usage?.state === 'used' && usage.shop === stale.storeCode;
    await this.db.redemption.update({
      where: { id: stale.id },
      data: done
        ? { status: 'DONE', finishedAt: new Date(), closureAt: usage.at, npId: np?.id ?? null, message: 'Brûlage interrompu, clôture constatée chez ASTEN.' }
        : { status: 'FAILED', finishedAt: new Date(), message: 'Brûlage interrompu : aucune clôture au nom du magasin chez ASTEN.' },
    });
  }

  /** Suivi et alertes après coup : une erreur ici ne doit pas masquer le résultat du brûlage. */
  private async quietly(reference: string, task: () => Promise<unknown>) {
    try {
      await task();
    } catch (error) {
      this.logger.error({ err: error, reference }, 'Suivi ou alerte impossible après un brûlage');
    }
  }

  /** Relit un bon chez ASTEN et applique son état au suivi (fiche du bon, après une action). */
  async refresh(reference: string): Promise<Np | null> {
    const found = await this.asten.findByReference(reference);
    const accepted = found.filter((np) => !Number(np.deleted_at ?? 0) && acceptedNpTypes().includes(choiceValue(np.np_type) ?? -1));
    if (accepted.length > 1) throw new BadRequestException(`${accepted.length} NP portent cette référence chez ASTEN : action impossible, à signaler à ASTEN.`);
    await observe(this.db, reference, accepted[0] ?? null, { source: 'controle', now: new Date() });
    return accepted[0] ?? null;
  }

  /** Désactive un bon chez ASTEN (clôture « LOY ») : il sera refusé partout, en caisse comme ici. */
  async deactivate(reference: string, reason: string, user: AuthUser) {
    if (process.env.SUPERVISOR_CAN_DEACTIVATE?.trim() === 'false') {
      throw new ForbiddenException('La désactivation des bons depuis cette application n’est pas activée (SUPERVISOR_CAN_DEACTIVATE).');
    }
    try {
      const np = await this.refresh(reference);
      if (!np) throw new NotFoundException('Bon introuvable chez ASTEN.');
      const usage = npUsage(np, deactivationShop());
      if (usage.state !== 'active') {
        throw new BadRequestException(usage.state === 'used' ? 'Ce bon est déjà utilisé : il est refusé partout.' : 'Ce bon est déjà désactivé.');
      }
      await this.asten.setClosure(np.id, { closure_date: new Date().toISOString(), closure_shop: deactivationShop() });
      await this.refresh(reference);
      this.logger.warn({ reference, by: user.email, reason }, 'Bon désactivé chez ASTEN');
      return { reference, deactivated: true };
    } catch (error) {
      if (error instanceof AstenError) throw new BadGatewayException(`ASTEN : ${error.message}`);
      throw error;
    }
  }

  /** Bon utilisé rouvert chez ASTEN : le clôture de nouveau avec sa première utilisation (date et magasin d'origine). */
  async reclose(reference: string) {
    const tracked = await this.db.trackedVoucher.findUnique({ where: { reference } });
    if (!tracked?.firstUseAt) throw new BadRequestException('Aucune utilisation d’origine connue pour ce bon.');
    try {
      const found = await this.asten.findByReference(reference);
      const accepted = found.filter((np) => !Number(np.deleted_at ?? 0) && acceptedNpTypes().includes(choiceValue(np.np_type) ?? -1));
      if (accepted.length !== 1) throw new BadRequestException('Le NP est introuvable ou en double chez ASTEN : vérifiez avec ASTEN.');
      if (npUsage(accepted[0], deactivationShop()).state !== 'active') {
        throw new BadRequestException('Le NP est déjà de nouveau clôturé chez ASTEN : la synchronisation mettra l’alerte à jour.');
      }
      await this.asten.setClosure(accepted[0].id, { closure_date: tracked.firstUseAt.toISOString(), closure_shop: tracked.firstUseShop });
      await this.refresh(reference);
      return tracked;
    } catch (error) {
      if (error instanceof AstenError) throw new BadGatewayException(`ASTEN : ${error.message}`);
      throw error;
    }
  }
}

function verificationWhere(query: VerificationQuery, user: AuthUser): Prisma.VerificationWhereInput {
  const scope = storeScope(user);
  if (scope && query.storeId && query.storeId !== scope) throw new ForbiddenException('Ce magasin est hors de votre périmètre.');
  return {
    storeId: scope ?? query.storeId,
    userId: query.userId,
    result: query.result,
    reference: query.q ? { contains: query.q.replace(/\s+/g, '').toUpperCase() } : undefined,
    at: query.from || query.to ? { gte: query.from, lte: query.to } : undefined,
  };
}

const listSelect = {
  id: true, at: true, reference: true, result: true, source: true, amount: true, npType: true, expiresAt: true, closureAt: true,
  closureShop: true, message: true, durationMs: true,
  user: { select: { id: true, fullName: true } }, store: { select: { id: true, name: true } },
} satisfies Prisma.VerificationSelect;

const serialize = <T extends { id: bigint }>(row: T) => ({ ...row, id: row.id.toString() });

@ApiTags('Vérifications')
@Controller('verifications')
export class VerificationsController {
  constructor(private readonly db: PrismaService, private readonly vouchers: VoucherService) {}

  /** Vérifie un bon (toutes les fonctions). La vérification est elle-même la trace : pas de double journalisation. */
  @Post()
  @HttpCode(200)
  @Audit('-')
  verify(@Body() dto: VerifyDto, @CurrentUser() user: AuthUser, @Req() req: AppRequest) {
    return this.vouchers.verify(user, dto.reference, req);
  }

  /**
   * Brûle le bon (comptes rattachés à un magasin) : clôture chez ASTEN au nom du magasin, rediffusée par rLoy aux
   * autres magasins. Refusé, avec alerte aux superviseurs, si le bon n'est pas utilisable dans ce magasin.
   */
  @Post('redeem/:reference')
  @HttpCode(200)
  @Audit('voucher.redeem', 'Voucher', 'reference')
  redeem(@Param('reference') reference: string, @Body() dto: RedeemDto, @CurrentUser() user: AuthUser, @Req() req: AppRequest) {
    return this.vouchers.redeem(user, reference, dto.ticketNumber, req);
  }

  /** Mes vérifications du jour (écran de l'hôtesse), avec les bons que j'ai brûlés. */
  @Get('mine')
  async mine(@CurrentUser() user: AuthUser) {
    const start = new Date();
    start.setUTCHours(0, 0, 0, 0); // Abidjan = UTC
    const [rows, redeemed] = await Promise.all([
      this.db.verification.findMany({ where: { userId: user.id, at: { gte: start } }, orderBy: { at: 'desc' }, take: 200, select: listSelect }),
      this.db.redemption.findMany({ where: { userId: user.id, status: 'DONE', startedAt: { gte: start } }, select: { reference: true, closureAt: true, ticketNumber: true } }),
    ]);
    const burnt = new Map(redeemed.map((row) => [row.reference, row]));
    // Le brûlage est indiqué sur la dernière vérification du bon.
    const seen = new Set<string>();
    return rows.map((row) => {
      const first = !seen.has(row.reference);
      seen.add(row.reference);
      const burn = first ? burnt.get(row.reference) : undefined;
      return { ...serialize(row), reference: shown(user, row.reference), redeemedAt: burn?.closureAt ?? null, ticketNumber: burn?.ticketNumber ?? null };
    });
  }

  @Get()
  @Roles('SUPERVISOR')
  async list(@Query() query: VerificationQuery, @CurrentUser() user: AuthUser): Promise<Page<unknown>> {
    const where = verificationWhere(query, user);
    const [rows, total] = await Promise.all([
      this.db.verification.findMany({ where, orderBy: { at: 'desc' }, ...paging(query), select: listSelect }),
      this.db.verification.count({ where }),
    ]);
    return { items: rows.map(serialize), total, page: query.page, pageSize: query.pageSize };
  }

  @Get('export')
  @Roles('SUPERVISOR')
  @Audit('verification.export', 'Verification')
  async export(@Query() query: VerificationQuery, @CurrentUser() user: AuthUser, @Res({ passthrough: true }) res: Response) {
    const rows = await this.db.verification.findMany({ where: verificationWhere(query, user), orderBy: { at: 'desc' }, take: 50000, select: listSelect });
    const header = ['date', 'magasin', 'verifie_par', 'reference', 'resultat', 'montant_fcfa', 'fin_validite', 'utilise_le', 'magasin_utilisation', 'source', 'message'];
    const lines = rows.map((row) => [
      row.at, row.store?.name, row.user.fullName, row.reference, RESULT_LABEL[row.result], row.amount, row.expiresAt, row.closureAt,
      row.closureShop, row.source, row.message,
    ].map(csvCell).join(';'));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="verifications-${new Date().toISOString().slice(0, 10)}.csv"`);
    return BOM + `${[header.join(';'), ...lines].join('\r\n')}\r\n`;
  }
}

@ApiTags('Bons')
@Controller('vouchers')
@Roles('SUPERVISOR')
export class VouchersController {
  constructor(private readonly db: PrismaService, private readonly vouchers: VoucherService) {}

  /** Fiche d'un bon : dernier état connu, historique ASTEN, vérifications et anomalies (tout le parc : enquête). */
  @Get(':reference')
  async get(@Param('reference') raw: string) {
    const reference = normalizeReference(raw);
    if (!reference) throw new NotFoundException('Référence invalide.');
    const [tracked, events, verifications, anomalies, redemptions] = await Promise.all([
      this.db.trackedVoucher.findUnique({ where: { reference } }),
      this.db.voucherEvent.findMany({ where: { reference }, orderBy: { observedAt: 'desc' }, take: 100 }),
      this.db.verification.findMany({ where: { reference }, orderBy: { at: 'desc' }, take: 200, select: listSelect }),
      this.db.anomaly.findMany({
        where: { reference }, orderBy: [{ status: 'asc' }, { firstSeenAt: 'desc' }], take: 100,
        include: { store: { select: { id: true, name: true } }, resolvedBy: { select: { fullName: true } } },
      }),
      this.db.redemption.findMany({
        where: { reference }, orderBy: { startedAt: 'desc' }, take: 50,
        include: { store: { select: { id: true, name: true } }, user: { select: { fullName: true } } },
      }),
    ]);
    if (!tracked && !verifications.length) throw new NotFoundException('Ce bon n’a jamais été vérifié dans l’application.');
    return {
      reference, tracked, events: events.map(serialize), verifications: verifications.map(serialize), anomalies: anomalies.map(serialize),
      redemptions: redemptions.map(serialize),
      canDeactivate: process.env.SUPERVISOR_CAN_DEACTIVATE?.trim() !== 'false',
    };
  }

  /** Relit le bon chez ASTEN maintenant. */
  @Post(':reference/refresh')
  @HttpCode(200)
  @Audit('voucher.refresh', 'Voucher', 'reference')
  async refresh(@Param('reference') raw: string) {
    const reference = normalizeReference(raw);
    if (!reference) throw new NotFoundException('Référence invalide.');
    try {
      await this.vouchers.refresh(reference);
    } catch (error) {
      if (error instanceof AstenError) throw new BadGatewayException(`ASTEN : ${error.message}`);
      throw error;
    }
    return this.get(reference);
  }

  /** Désactive le bon chez ASTEN (perte, vol, fraude) : motif obligatoire, journalisé. */
  @Post(':reference/deactivate')
  @HttpCode(200)
  @Audit('voucher.deactivate', 'Voucher', 'reference')
  async deactivate(@Param('reference') raw: string, @Body() dto: ReasonDto, @CurrentUser() user: AuthUser) {
    const reference = normalizeReference(raw);
    if (!reference) throw new NotFoundException('Référence invalide.');
    await this.vouchers.deactivate(reference, dto.reason, user);
    return this.get(reference);
  }
}

@Module({
  providers: [VoucherService],
  controllers: [VerificationsController, VouchersController],
  exports: [VoucherService],
})
export class VerificationsModule {}
