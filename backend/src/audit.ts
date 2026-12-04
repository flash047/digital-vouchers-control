import {
  Body, CallHandler, Controller, ExecutionContext, Get, HttpException, Injectable, Logger, Module, NestInterceptor,
  Post, Query, Res,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsDate, IsIn, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import type { Response } from 'express';
import { Observable, tap } from 'rxjs';
import {
  AppRequest, Audit, AUDIT, AuditMeta, AuthUser, clientIp, CurrentUser, Page, PageQuery, paging, Roles,
} from './common/http';
import { PrismaService } from './prisma.service';

export type AuditEntry = {
  action: string;
  user?: Pick<AuthUser, 'id' | 'email'> | null;
  userEmail?: string;
  entityType?: string;
  entityId?: string;
  success?: boolean;
  statusCode?: number;
  durationMs?: number;
  details?: Record<string, unknown>;
  req?: AppRequest;
};

const BOM = String.fromCharCode(0xfeff);
const SECRET_KEYS = /pass(word)?|token|secret|cookie/i;

/** Retire les secrets et tronque les valeurs volumineuses avant journalisation. */
export function sanitize(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value;
  if (depth > 4) return '[…]';
  if (typeof value === 'string') return value.length > 500 ? `${value.slice(0, 500)}…` : value;
  if (Array.isArray(value)) return value.slice(0, 50).map((item) => sanitize(item, depth + 1));
  if (typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, item]) =>
      [key, SECRET_KEYS.test(key) ? '[masqué]' : sanitize(item, depth + 1)]));
  }
  return value;
}

@Injectable()
export class AuditService {
  private readonly logger = new Logger('Audit');

  constructor(private readonly db: PrismaService) {}

  /** N'interrompt jamais la requête : une erreur de journalisation est tracée dans les logs. */
  async record(entry: AuditEntry): Promise<void> {
    const req = entry.req;
    try {
      await this.db.auditLog.create({
        data: {
          action: entry.action,
          userId: entry.user?.id ?? null,
          userEmail: entry.user?.email ?? entry.userEmail ?? null,
          entityType: entry.entityType ?? null,
          entityId: entry.entityId ?? null,
          success: entry.success ?? true,
          method: req?.method ?? null,
          path: req?.originalUrl?.slice(0, 300) ?? null,
          statusCode: entry.statusCode ?? null,
          durationMs: entry.durationMs ?? null,
          ip: req ? clientIp(req) ?? null : null,
          userAgent: req?.headers['user-agent']?.slice(0, 300) ?? null,
          details: entry.details ? (sanitize(entry.details) as Prisma.InputJsonValue) : Prisma.JsonNull,
        },
      });
    } catch (error) {
      this.logger.error({ err: error, action: entry.action }, 'Échec d’écriture du journal d’activité');
    }
  }
}

/**
 * Journalise automatiquement toute requête qui modifie des données (POST, PUT, PATCH, DELETE)
 * ainsi que les lectures explicitement annotées avec @Audit.
 */
@Injectable()
export class AuditInterceptor implements NestInterceptor {
  constructor(private readonly reflector: Reflector, private readonly audit: AuditService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const req = context.switchToHttp().getRequest<AppRequest>();
    const meta = this.reflector.getAllAndOverride<AuditMeta | undefined>(AUDIT, [context.getHandler(), context.getClass()]);
    const mutating = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
    if ((!mutating && !meta) || meta?.action === '-') return next.handle();

    const started = Date.now();
    const action = meta?.action ?? `${req.method} ${req.route?.path ?? req.path}`;
    const rawParam: unknown = meta?.entityParam ? req.params?.[meta.entityParam] : undefined;
    const paramId = typeof rawParam === 'string' ? rawParam : undefined;
    const write = (success: boolean, statusCode: number, result?: unknown, error?: unknown) => {
      const resultId = result && typeof result === 'object' && 'id' in result ? String((result as { id: unknown }).id) : undefined;
      void this.audit.record({
        action, user: req.user, entityType: meta?.entityType, entityId: paramId ?? resultId,
        success, statusCode, durationMs: Date.now() - started, req,
        details: {
          ...(mutating && req.body && Object.keys(req.body).length ? { body: req.body } : {}),
          ...(Object.keys(req.query ?? {}).length ? { query: req.query } : {}),
          ...(error ? { error: error instanceof Error ? error.message : String(error) } : {}),
        },
      });
    };
    return next.handle().pipe(tap({
      next: (result) => write(true, context.switchToHttp().getResponse<Response>().statusCode, result),
      error: (error) => write(false, error instanceof HttpException ? error.getStatus() : 500, undefined, error),
    }));
  }
}

class AuditQuery extends PageQuery {
  @IsOptional() @IsUUID() userId?: string;
  @IsOptional() @IsString() @MaxLength(100) action?: string;
  @IsOptional() @IsString() @MaxLength(50) entityType?: string;
  @IsOptional() @IsString() @MaxLength(100) entityId?: string;
  @IsOptional() @Type(() => Date) @IsDate() from?: Date;
  @IsOptional() @Type(() => Date) @IsDate() to?: Date;
  @IsOptional() @Transform(({ value }) => value === 'true' ? true : value === 'false' ? false : value) @IsBoolean()
  success?: boolean;
}

const CLIENT_EVENTS = ['audit.view'] as const;

class ClientEventDto {
  @IsIn(CLIENT_EVENTS) action!: (typeof CLIENT_EVENTS)[number];
  @IsOptional() @IsString() @MaxLength(50) entityType?: string;
  @IsOptional() @IsString() @MaxLength(100) entityId?: string;
}

function auditWhere(query: AuditQuery): Prisma.AuditLogWhereInput {
  return {
    userId: query.userId,
    action: query.action ? { startsWith: query.action } : undefined,
    entityType: query.entityType,
    entityId: query.entityId,
    success: query.success,
    at: query.from || query.to ? { gte: query.from, lte: query.to } : undefined,
  };
}

function csvCell(value: unknown): string {
  const text = value === null || value === undefined ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
  // Neutralise les formules lors de l'ouverture dans un tableur.
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return `"${safe.replace(/"/g, '""')}"`;
}

@ApiTags('Journal d’activité')
@Controller('audit')
export class AuditController {
  constructor(private readonly db: PrismaService, private readonly audit: AuditService) {}

  @Get()
  @Roles('ADMIN')
  async list(@Query() query: AuditQuery): Promise<Page<unknown>> {
    const where = auditWhere(query);
    const [rows, total] = await Promise.all([
      this.db.auditLog.findMany({
        where, orderBy: { id: 'desc' }, ...paging(query),
        include: { user: { select: { fullName: true } } },
      }),
      this.db.auditLog.count({ where }),
    ]);
    return { items: rows.map((row) => ({ ...row, id: row.id.toString() })), total, page: query.page, pageSize: query.pageSize };
  }

  @Get('actions')
  @Roles('ADMIN')
  async actions() {
    const rows = await this.db.auditLog.findMany({ distinct: ['action'], select: { action: true }, orderBy: { action: 'asc' } });
    return rows.map((row) => row.action);
  }

  @Get('export')
  @Roles('ADMIN')
  @Audit('audit.export', 'AuditLog')
  async export(@Query() query: AuditQuery, @Res({ passthrough: true }) res: Response) {
    const rows = await this.db.auditLog.findMany({ where: auditWhere(query), orderBy: { id: 'desc' }, take: 50000 });
    const header = ['id', 'date', 'utilisateur', 'action', 'type', 'element', 'succes', 'methode', 'chemin', 'statut', 'duree_ms', 'ip', 'navigateur', 'details'];
    const lines = rows.map((r) => [
      r.id.toString(), r.at.toISOString(), r.userEmail, r.action, r.entityType, r.entityId, r.success ? 'oui' : 'non',
      r.method, r.path, r.statusCode, r.durationMs, r.ip, r.userAgent, r.details,
    ].map(csvCell).join(';'));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="journal-activite-${new Date().toISOString().slice(0, 10)}.csv"`);
    return BOM + `${[header.join(';'), ...lines].join('\r\n')}\r\n`;
  }

  /** Événements d'interface (consultation du journal). */
  @Post('events')
  @Audit('-')
  async event(@Body() body: ClientEventDto, @CurrentUser() user: AuthUser, @Res({ passthrough: true }) res: Response) {
    await this.audit.record({ action: `ui.${body.action}`, user, entityType: body.entityType, entityId: body.entityId, req: res.req as AppRequest });
    res.status(204);
  }
}

@Module({
  providers: [AuditService, AuditInterceptor],
  controllers: [AuditController],
  exports: [AuditService, AuditInterceptor],
})
export class AuditModule {}
