import {
  ArgumentsHost, Catch, createParamDecorator, ExceptionFilter, ExecutionContext, HttpException, HttpStatus,
  Logger, SetMetadata,
} from '@nestjs/common';
import { CheckoutType, Prisma, Role } from '@prisma/client';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Max, Min } from 'class-validator';
import type { Request, Response } from 'express';

export type AuthUser = {
  id: string;
  email: string;
  fullName: string;
  role: Role;
  mustChangePassword: boolean;
  sessionId: string;
  storeId: string | null;
  storeName: string | null;
  storeCode: string | null;
  /** Type de caisse du magasin : seul un magasin « OTHER » (sans caisse ASTEN) brûle les bons dans l’application. */
  storeCheckout: CheckoutType | null;
};

export type AppRequest = Request & { user?: AuthUser; id?: string | number | object };

export const IS_PUBLIC = 'isPublic';
export const ROLES = 'roles';
export const ALLOW_PENDING_PASSWORD = 'allowPendingPassword';
export const AUDIT = 'audit';

export type AuditMeta = { action: string; entityType?: string; entityParam?: string };

/** Route accessible sans session. */
export const Public = () => SetMetadata(IS_PUBLIC, true);
/** Route réservée à certains rôles (ADMIN a toujours accès). */
export const Roles = (...roles: Role[]) => SetMetadata(ROLES, roles);
/** Route accessible même si l'utilisateur doit changer son mot de passe. */
export const AllowPendingPassword = () => SetMetadata(ALLOW_PENDING_PASSWORD, true);

/** Rôles toujours rattachés à un magasin actif (hôtesse, RAF) : sans magasin actif, pas de session. */
export const STORE_ROLES: readonly Role[] = ['HOSTESS', 'RAF'];
export const storeBound = (role: Role) => STORE_ROLES.includes(role);
/** Nomme l'action journalisée pour une route qui modifie des données. */
export const Audit = (action: string, entityType?: string, entityParam = 'id') =>
  SetMetadata(AUDIT, { action, entityType, entityParam } satisfies AuditMeta);

export const CurrentUser = createParamDecorator((_: unknown, ctx: ExecutionContext): AuthUser => {
  const user = ctx.switchToHttp().getRequest<AppRequest>().user;
  if (!user) throw new HttpException('Session requise.', HttpStatus.UNAUTHORIZED);
  return user;
});

export function clientIp(req: Request): string | undefined {
  return req.ip ?? req.socket.remoteAddress ?? undefined;
}

export class PageQuery {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1)
  page = 1;

  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200)
  pageSize = 25;
}

export type Page<T> = { items: T[]; total: number; page: number; pageSize: number };

export function paging(query: PageQuery) {
  return { skip: (query.page - 1) * query.pageSize, take: query.pageSize };
}

/** Réponses d'erreur homogènes : { statusCode, error, message, requestId }. */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('Erreurs');

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<AppRequest>();
    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let message = 'Erreur interne. Réessayez ou contactez l’administrateur.';

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const body = exception.getResponse();
      const raw = typeof body === 'string' ? body : (body as { message?: unknown }).message;
      message = Array.isArray(raw) ? raw.join(' ') : typeof raw === 'string' ? raw : exception.message;
    } else if (exception instanceof Prisma.PrismaClientKnownRequestError) {
      if (exception.code === 'P2002') {
        status = HttpStatus.CONFLICT;
        message = 'Cette valeur existe déjà.';
      } else if (exception.code === 'P2025') {
        status = HttpStatus.NOT_FOUND;
        message = 'Élément introuvable.';
      }
    }
    if (status >= 500) this.logger.error(exception);
    res.status(status).json({
      statusCode: status,
      error: HttpStatus[status] ?? 'Error',
      message,
      requestId: req.id,
    });
  }
}
