/**
 * Module des anomalies (superviseurs) : liste, compteurs, classement motivé et actions de réaction chez ASTEN
 * (désactivation d'un bon suspect, nouvelle clôture d'un bon utilisé rouvert).
 */
import {
  BadRequestException, Body, Controller, ForbiddenException, Get, HttpCode, Module, NotFoundException, Param, Post, Query,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { AnomalyKind, AnomalyStatus, Prisma, Severity } from '@prisma/client';
import { Transform } from 'class-transformer';
import { IsEnum, IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';
import { Audit, AuthUser, CurrentUser, Page, PageQuery, paging, Roles } from './common/http';
import { syncHealth } from './monitoring';
import { PrismaService } from './prisma.service';
import { storeScope, VerificationsModule, VoucherService } from './verifications';

class AnomalyQuery extends PageQuery {
  @IsOptional() @IsEnum(AnomalyStatus) status?: AnomalyStatus;
  @IsOptional() @IsEnum(AnomalyKind) kind?: AnomalyKind;
  @IsOptional() @IsEnum(Severity) severity?: Severity;
  @IsOptional() @IsUUID() storeId?: string;
  @IsOptional() @IsString() @MaxLength(80) q?: string;
}

class ResolveDto {
  @Transform(({ value }) => typeof value === 'string' ? value.trim() : value)
  @IsString() @MinLength(3, { message: 'Indiquez les constats et mesures prises.' }) @MaxLength(500)
  resolution!: string;
}

const ID = /^\d{1,18}$/;
const include = {
  store: { select: { id: true, name: true } },
  resolvedBy: { select: { fullName: true } },
} satisfies Prisma.AnomalyInclude;

const serialize = <T extends { id: bigint }>(row: T) => ({ ...row, id: row.id.toString() });

@ApiTags('Anomalies')
@Controller('anomalies')
@Roles('SUPERVISOR')
export class AnomaliesController {
  constructor(private readonly db: PrismaService, private readonly vouchers: VoucherService) {}

  private where(query: AnomalyQuery, user: AuthUser): Prisma.AnomalyWhereInput {
    const scope = storeScope(user);
    if (scope && query.storeId && query.storeId !== scope) throw new ForbiddenException('Ce magasin est hors de votre périmètre.');
    return {
      storeId: scope ?? query.storeId,
      status: query.status,
      kind: query.kind,
      severity: query.severity,
      ...(query.q ? { reference: { contains: query.q.replace(/\s+/g, '').toUpperCase() } } : {}),
    };
  }

  @Get()
  async list(@Query() query: AnomalyQuery, @CurrentUser() user: AuthUser): Promise<Page<unknown>> {
    const where = this.where(query, user);
    const [ids, total] = await Promise.all([
      // Ouvertes d'abord, puis les plus graves, puis les plus récentes.
      this.db.anomaly.findMany({ where, select: { id: true }, orderBy: [{ status: 'asc' }, { severity: 'asc' }, { lastSeenAt: 'desc' }], ...paging(query) }),
      this.db.anomaly.count({ where }),
    ]);
    const rows = await this.db.anomaly.findMany({ where: { id: { in: ids.map((row) => row.id) } }, include });
    const byId = new Map(rows.map((row) => [row.id, row]));
    return { items: ids.map((row) => serialize(byId.get(row.id)!)), total, page: query.page, pageSize: query.pageSize };
  }

  /** Compteurs (menu, bandeau, tableau de bord) et santé de la liaison ASTEN. */
  @Get('summary')
  async summary(@CurrentUser() user: AuthUser) {
    const scope = storeScope(user);
    const open = await this.db.anomaly.groupBy({
      by: ['severity', 'kind'], where: { status: 'OPEN', ...(scope ? { storeId: scope } : {}) }, _count: { _all: true },
    });
    const count = (filter: (row: (typeof open)[number]) => boolean) => open.filter(filter).reduce((sum, row) => sum + row._count._all, 0);
    return {
      open: count(() => true),
      high: count((row) => row.severity === 'HIGH'),
      bySeverity: { HIGH: count((row) => row.severity === 'HIGH'), MEDIUM: count((row) => row.severity === 'MEDIUM'), LOW: count((row) => row.severity === 'LOW') },
      byKind: Object.fromEntries(Object.values(AnomalyKind).map((kind) => [kind, count((row) => row.kind === kind)]).filter(([, n]) => n)),
      sync: await syncHealth(this.db),
    };
  }

  /** Derniers envois d'alertes (e-mail, webhook) : permet de vérifier qu'ils partent bien. */
  @Get('notifications')
  async notifications() {
    const rows = await this.db.notification.findMany({
      orderBy: { id: 'desc' }, take: 30,
      select: { id: true, kind: true, channel: true, subject: true, status: true, attempts: true, lastError: true, createdAt: true, sentAt: true },
    });
    return rows.map(serialize);
  }

  @Get(':id')
  async get(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return serialize(await this.find(id, user));
  }

  /** Classe une alerte après examen (motif obligatoire, tracé dans le journal). */
  @Post(':id/resolve')
  @HttpCode(200)
  @Audit('anomaly.resolve', 'Anomaly')
  async resolve(@Param('id') id: string, @Body() dto: ResolveDto, @CurrentUser() user: AuthUser) {
    const anomaly = await this.find(id, user);
    if (anomaly.status !== 'OPEN') throw new BadRequestException('Cette anomalie est déjà traitée.');
    return serialize(await this.close(anomaly.id, user, dto.resolution));
  }

  /** Bon suspect : désactivation chez ASTEN (refusé partout ensuite), puis classement de l'alerte avec le motif. */
  @Post(':id/deactivate')
  @HttpCode(200)
  @Audit('anomaly.deactivate', 'Anomaly')
  async deactivate(@Param('id') id: string, @Body() dto: ResolveDto, @CurrentUser() user: AuthUser) {
    const anomaly = await this.find(id, user);
    if (anomaly.status !== 'OPEN' || !anomaly.reference) throw new BadRequestException('Seule une alerte ouverte portant sur un bon permet de le désactiver.');
    await this.vouchers.deactivate(anomaly.reference, dto.resolution, user);
    return serialize(await this.close(anomaly.id, user, `Bon désactivé chez ASTEN. ${dto.resolution}`));
  }

  /** Bon utilisé rouvert chez ASTEN : nouvelle clôture avec l'utilisation d'origine, puis classement. */
  @Post(':id/reclose')
  @HttpCode(200)
  @Audit('anomaly.reclose', 'Anomaly')
  async reclose(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    const anomaly = await this.find(id, user);
    if (anomaly.status !== 'OPEN' || anomaly.kind !== 'USED_NP_REOPENED' || !anomaly.reference) {
      throw new BadRequestException('Seule une alerte ouverte de bon utilisé rouvert permet une nouvelle clôture.');
    }
    const tracked = await this.vouchers.reclose(anomaly.reference);
    return serialize(await this.close(anomaly.id, user,
      `NP de nouveau clôturé chez ASTEN avec l’utilisation d’origine (${tracked.firstUseAt?.toISOString()}${tracked.firstUseShop ? `, magasin ${tracked.firstUseShop}` : ''}).`));
  }

  private close(id: bigint, user: AuthUser, resolution: string) {
    return this.db.anomaly.update({
      where: { id }, data: { status: 'RESOLVED', resolvedAt: new Date(), resolvedById: user.id, resolution: resolution.slice(0, 600) }, include,
    });
  }

  private async find(id: string, user: AuthUser) {
    if (!ID.test(id)) throw new NotFoundException('Anomalie introuvable.');
    const anomaly = await this.db.anomaly.findUnique({ where: { id: BigInt(id) }, include });
    const scope = storeScope(user);
    if (!anomaly || (scope && anomaly.storeId !== scope)) throw new NotFoundException('Anomalie introuvable.');
    return anomaly;
  }
}

@Module({ imports: [VerificationsModule], controllers: [AnomaliesController] })
export class AnomaliesModule {}
