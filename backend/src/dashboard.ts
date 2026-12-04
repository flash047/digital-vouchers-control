import { Controller, Get, Module, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { SkipThrottle } from '@nestjs/throttler';
import { AuthUser, CurrentUser, Public, Roles } from './common/http';
import { syncHealth } from './monitoring';
import { PrismaService } from './prisma.service';
import { storeScope } from './verifications';
import { CensusCache, takeCensus } from './census';
import { acceptedNpTypes, astenClientFromEnv, deactivationShop } from './rpos/client';

/** Tableau de bord des superviseurs : activité du jour, tendance sur 14 jours, anomalies ouvertes, liaison ASTEN. */
@ApiTags('Tableau de bord')
@Controller('dashboard')
@Roles('SUPERVISOR')
export class DashboardController {
  private readonly census = new CensusCache(() => {
    const client = astenClientFromEnv();
    return takeCensus((filters) => client.countNps(filters), acceptedNpTypes(), deactivationShop());
  }, Number(process.env.ASTEN_CENSUS_SECONDS?.trim() || 120) * 1000);

  constructor(private readonly db: PrismaService) {}

  @Get()
  async get(@CurrentUser() user: AuthUser) {
    const scope = storeScope(user);
    const start = new Date();
    start.setUTCHours(0, 0, 0, 0); // Abidjan = UTC
    const since = new Date(start.getTime() - 13 * 86400000);
    const storeFilter = scope ? Prisma.sql`AND "storeId" = ${scope}` : Prisma.empty;

    const [today, daily, anomalies, recent, stores, sync, valueToday, redeemedToday] = await Promise.all([
      this.db.verification.groupBy({ by: ['result'], where: { at: { gte: start }, ...(scope ? { storeId: scope } : {}) }, _count: { _all: true } }),
      this.db.$queryRaw<{ day: Date; total: bigint; valid: bigint; refused: bigint }[]>`
        SELECT date_trunc('day', "at") AS day, count(*) AS total,
               count(*) FILTER (WHERE "result" = 'VALID') AS valid,
               count(*) FILTER (WHERE "result" IN ('USED', 'DEACTIVATED', 'EXPIRED', 'NOT_YET_VALID', 'NOT_ALLOWED_HERE', 'UNKNOWN', 'AMBIGUOUS')) AS refused
        FROM "Verification" WHERE "at" >= ${since} ${storeFilter}
        GROUP BY 1 ORDER BY 1`,
      this.db.anomaly.groupBy({ by: ['severity'], where: { status: 'OPEN', ...(scope ? { storeId: scope } : {}) }, _count: { _all: true } }),
      this.db.anomaly.findMany({
        where: { status: 'OPEN', ...(scope ? { storeId: scope } : {}) }, orderBy: [{ severity: 'asc' }, { lastSeenAt: 'desc' }], take: 6,
        select: { id: true, kind: true, severity: true, reference: true, detail: true, lastSeenAt: true, occurrences: true, store: { select: { name: true } } },
      }),
      scope ? Promise.resolve([]) : this.db.$queryRaw<{ storeId: string | null; name: string | null; total: bigint; refused: bigint }[]>`
        SELECT v."storeId", s."name", count(*) AS total, count(*) FILTER (WHERE v."result" <> 'VALID') AS refused
        FROM "Verification" v LEFT JOIN "Store" s ON s."id" = v."storeId"
        WHERE v."at" >= ${start} GROUP BY 1, 2 ORDER BY 3 DESC LIMIT 10`,
      syncHealth(this.db),
      this.db.verification.aggregate({ where: { at: { gte: start }, result: 'VALID', ...(scope ? { storeId: scope } : {}) }, _sum: { amount: true } }),
      this.db.redemption.aggregate({ where: { startedAt: { gte: start }, status: 'DONE', ...(scope ? { storeId: scope } : {}) }, _count: { _all: true }, _sum: { amount: true } }),
    ]);

    const days = Array.from({ length: 14 }, (_, i) => new Date(since.getTime() + i * 86400000).toISOString().slice(0, 10));
    const byDay = new Map(daily.map((row) => [new Date(row.day).toISOString().slice(0, 10), row]));
    return {
      scope: scope ? { storeId: scope, storeName: user.storeName } : null,
      today: Object.fromEntries(today.map((row) => [row.result, row._count._all])),
      validAmountToday: valueToday._sum.amount ?? 0,
      redeemedToday: { count: redeemedToday._count._all, amount: redeemedToday._sum.amount ?? 0 },
      daily: days.map((day) => ({
        day, total: Number(byDay.get(day)?.total ?? 0), valid: Number(byDay.get(day)?.valid ?? 0), refused: Number(byDay.get(day)?.refused ?? 0),
      })),
      anomalies: Object.fromEntries(anomalies.map((row) => [row.severity, row._count._all])),
      recentAnomalies: recent.map((row) => ({ ...row, id: row.id.toString() })),
      stores: stores.map((row) => ({ storeId: row.storeId, name: row.name ?? 'Siège', total: Number(row.total), refused: Number(row.refused) })),
      sync,
    };
  }

  /**
   * Bons chez ASTEN : nombre total et répartition par état (tout le parc ASTEN : un bon n'appartient pas à un magasin).
   * Requête séparée du tableau de bord pour qu'une lenteur d'ASTEN ne le bloque pas. ?refresh=1 force la relecture.
   */
  @Get('asten')
  async asten(@Query('refresh') refresh?: string) {
    const { census, error } = await this.census.get(refresh === '1');
    const redeemed = await this.db.redemption.count({ where: { status: 'DONE' } });
    return {
      census: census ? { ...census, at: census.at.toISOString() } : null,
      error: error ? `ASTEN : ${error}` : null,
      redeemedInApp: redeemed,
      types: acceptedNpTypes(),
    };
  }
}

@ApiTags('Santé')
@Controller('health')
export class HealthController {
  constructor(private readonly db: PrismaService) {}

  @Public()
  @SkipThrottle()
  @Get()
  async health() {
    await this.db.$queryRaw`SELECT 1`;
    return { status: 'ok' };
  }
}

@Module({ controllers: [DashboardController, HealthController] })
export class DashboardModule {}
