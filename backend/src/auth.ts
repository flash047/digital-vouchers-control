import {
  Body, CanActivate, Controller, ExecutionContext, ForbiddenException, Get, HttpCode, Injectable, Logger, Module,
  OnApplicationBootstrap, OnModuleDestroy, Post, Req, Res, UnauthorizedException, BadRequestException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Role, Store, User } from '@prisma/client';
import { Transform } from 'class-transformer';
import { IsEmail, IsString, MaxLength, MinLength } from 'class-validator';
import type { Response } from 'express';
import { AuditModule, AuditService } from './audit';
import {
  ALLOW_PENDING_PASSWORD, AllowPendingPassword, AppRequest, Audit, AuthUser, clientIp, CurrentUser, IS_PUBLIC,
  Public, ROLES, storeBound,
} from './common/http';
import { hashPassword, newSessionToken, passwordProblem, sha256, verifyPassword } from './common/password';
import { config } from './config';
import { PrismaService } from './prisma.service';

const DUMMY_HASH = 'scrypt$32768$8$1$AAAAAAAAAAAAAAAAAAAAAA$' + 'A'.repeat(86);

export function publicUser(user: User & { store?: Store | null }) {
  return {
    id: user.id, email: user.email, fullName: user.fullName, role: user.role, active: user.active,
    mustChangePassword: user.mustChangePassword, lastLoginAt: user.lastLoginAt, lockedUntil: user.lockedUntil,
    createdAt: user.createdAt, storeId: user.storeId,
    store: user.store ? { id: user.store.id, name: user.store.name, code: user.store.code, active: user.store.active } : null,
  };
}

class LoginDto {
  @Transform(({ value }) => typeof value === 'string' ? value.trim().toLowerCase() : value)
  @IsEmail({}, { message: 'Adresse e-mail invalide.' }) @MaxLength(254)
  email!: string;

  @IsString() @MinLength(1, { message: 'Mot de passe requis.' }) @MaxLength(128)
  password!: string;
}

class ChangePasswordDto {
  @IsString() @MaxLength(128) currentPassword!: string;
  @IsString() @MaxLength(128) newPassword!: string;
}

@Injectable()
export class AuthService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('Auth');
  private cleanup?: NodeJS.Timeout;

  constructor(private readonly db: PrismaService, private readonly audit: AuditService) {}

  async onApplicationBootstrap() {
    await this.bootstrapAdmin();
    this.cleanup = setInterval(() => {
      void this.db.session.deleteMany({ where: { expiresAt: { lt: new Date() } } })
        .catch((error) => this.logger.warn({ err: error }, 'Purge des sessions impossible'));
    }, 60 * 60 * 1000);
    this.cleanup.unref();
  }

  onModuleDestroy() {
    if (this.cleanup) clearInterval(this.cleanup);
  }

  /** Crée le premier administrateur à partir de ADMIN_EMAIL / ADMIN_PASSWORD si la base n'a aucun compte. */
  private async bootstrapAdmin() {
    if (await this.db.user.count()) return;
    const { email, password, fullName } = config.bootstrapAdmin;
    if (!email || !password) {
      throw new Error('Aucun compte n’existe : définissez ADMIN_EMAIL et ADMIN_PASSWORD dans .env pour créer l’administrateur initial.');
    }
    const problem = passwordProblem(password);
    if (problem) throw new Error(`ADMIN_PASSWORD invalide : ${problem}`);
    const created = await this.db.user.createMany({
      data: [{ email, fullName, role: 'ADMIN', passwordHash: await hashPassword(password) }], skipDuplicates: true,
    });
    if (created.count) {
      this.logger.log(`Administrateur initial créé : ${email}`);
      await this.audit.record({ action: 'user.bootstrap', userEmail: 'système', entityType: 'User', details: { email } });
    }
  }

  async login(dto: LoginDto, req: AppRequest) {
    const user = await this.db.user.findUnique({ where: { email: dto.email }, include: { store: true } });
    const fail = async (reason: string, message = 'Adresse e-mail ou mot de passe incorrect.') => {
      await this.audit.record({
        action: 'auth.login', success: false, statusCode: 401, userEmail: dto.email, entityType: 'User',
        entityId: user?.id, details: { reason }, req,
      });
      throw new UnauthorizedException(message);
    };
    if (!user) {
      await verifyPassword(dto.password, DUMMY_HASH);
      return fail('compte inconnu');
    }
    if (user.lockedUntil && user.lockedUntil > new Date()) {
      const minutes = Math.ceil((user.lockedUntil.getTime() - Date.now()) / 60000);
      return fail('compte verrouillé', `Compte temporairement verrouillé après plusieurs échecs. Réessayez dans ${minutes} min.`);
    }
    const valid = await verifyPassword(dto.password, user.passwordHash);
    if (!user.active) return fail('compte désactivé');
    if (valid && storeBound(user.role) && !user.store?.active) {
      return fail('magasin inactif', 'Votre compte n’est rattaché à aucun magasin actif. Contactez votre administrateur.');
    }
    if (!valid) {
      const failures = user.failedLogins + 1;
      const lock = failures >= config.login.maxFailures;
      await this.db.user.update({
        where: { id: user.id },
        data: lock
          ? { failedLogins: 0, lockedUntil: new Date(Date.now() + config.login.lockMinutes * 60000) }
          : { failedLogins: failures },
      });
      if (lock) await this.audit.record({ action: 'auth.lock', success: false, user, entityType: 'User', entityId: user.id, req });
      return fail('mot de passe incorrect');
    }
    const token = newSessionToken();
    const now = Date.now();
    await this.db.$transaction([
      this.db.user.update({ where: { id: user.id }, data: { failedLogins: 0, lockedUntil: null, lastLoginAt: new Date(now) } }),
      this.db.session.create({
        data: {
          tokenHash: sha256(token), userId: user.id, ip: clientIp(req), userAgent: req.headers['user-agent']?.slice(0, 300),
          expiresAt: new Date(now + config.session.ttlHours * 3600000),
        },
      }),
    ]);
    await this.audit.record({ action: 'auth.login', user, entityType: 'User', entityId: user.id, statusCode: 200, req });
    return { token, user: publicUser(user) };
  }

  async resolve(token: string | undefined): Promise<AuthUser | null> {
    if (!token) return null;
    const session = await this.db.session.findUnique({ where: { tokenHash: sha256(token) }, include: { user: { include: { store: true } } } });
    if (!session) return null;
    const now = Date.now();
    const idleLimit = session.lastSeenAt.getTime() + config.session.idleMinutes * 60000;
    const storeClosed = storeBound(session.user.role) && !session.user.store?.active;
    if (session.expiresAt.getTime() <= now || idleLimit <= now || !session.user.active || storeClosed) {
      await this.db.session.deleteMany({ where: { id: session.id } });
      return null;
    }
    if (now - session.lastSeenAt.getTime() > 60000) {
      await this.db.session.updateMany({ where: { id: session.id }, data: { lastSeenAt: new Date(now) } });
    }
    const { user } = session;
    return {
      id: user.id, email: user.email, fullName: user.fullName, role: user.role,
      mustChangePassword: user.mustChangePassword, sessionId: session.id,
      storeId: user.storeId, storeName: user.store?.name ?? null, storeCode: user.store?.code ?? null, storeCheckout: user.store?.checkoutType ?? null,
    };
  }

  async logout(user: AuthUser, req: AppRequest) {
    await this.db.session.deleteMany({ where: { id: user.sessionId } });
    await this.audit.record({ action: 'auth.logout', user, entityType: 'User', entityId: user.id, req });
  }

  async changePassword(user: AuthUser, dto: ChangePasswordDto, req: AppRequest) {
    const record = await this.db.user.findUniqueOrThrow({ where: { id: user.id } });
    if (!(await verifyPassword(dto.currentPassword, record.passwordHash))) {
      await this.audit.record({ action: 'auth.password.change', success: false, statusCode: 400, user, entityType: 'User', entityId: user.id, details: { reason: 'mot de passe actuel incorrect' }, req });
      throw new BadRequestException('Mot de passe actuel incorrect.');
    }
    const problem = passwordProblem(dto.newPassword);
    if (problem) throw new BadRequestException(problem);
    if (dto.newPassword === dto.currentPassword) throw new BadRequestException('Choisissez un mot de passe différent de l’actuel.');
    const updated = await this.db.user.update({
      where: { id: user.id }, data: { passwordHash: await hashPassword(dto.newPassword), mustChangePassword: false }, include: { store: true },
    });
    // Les autres sessions de l'utilisateur sont révoquées.
    await this.db.session.deleteMany({ where: { userId: user.id, id: { not: user.sessionId } } });
    await this.audit.record({ action: 'auth.password.change', user, entityType: 'User', entityId: user.id, req });
    return publicUser(updated);
  }
}

/** Garde globale : session obligatoire, changement de mot de passe imposé, contrôle des rôles. */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly reflector: Reflector, private readonly auth: AuthService, private readonly audit: AuditService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;
    const req = context.switchToHttp().getRequest<AppRequest>();
    const user = await this.auth.resolve(req.cookies?.[config.session.cookieName]);
    if (!user) throw new UnauthorizedException('Session expirée. Reconnectez-vous.');
    req.user = user;
    if (user.mustChangePassword && !this.reflector.getAllAndOverride<boolean>(ALLOW_PENDING_PASSWORD, targets)) {
      throw new ForbiddenException('Vous devez changer votre mot de passe avant de continuer.');
    }
    const roles = this.reflector.getAllAndOverride<Role[] | undefined>(ROLES, targets);
    if (roles?.length && user.role !== 'ADMIN' && !roles.includes(user.role)) {
      await this.audit.record({ action: 'access.denied', success: false, statusCode: 403, user, details: { required: roles }, req });
      throw new ForbiddenException('Vous n’avez pas les droits nécessaires pour cette action.');
    }
    return true;
  }
}

function setSessionCookie(res: Response, token: string) {
  res.cookie(config.session.cookieName, token, {
    httpOnly: true, sameSite: 'strict', secure: config.session.secureCookie, path: '/api',
    maxAge: config.session.ttlHours * 3600000,
  });
}

@ApiTags('Authentification')
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService, private readonly db: PrismaService) {}

  @Public()
  @Post('login')
  @HttpCode(200)
  @Audit('-')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async login(@Body() dto: LoginDto, @Req() req: AppRequest, @Res({ passthrough: true }) res: Response) {
    const { token, user } = await this.auth.login(dto, req);
    setSessionCookie(res, token);
    return user;
  }

  @Post('logout')
  @HttpCode(204)
  @Audit('-')
  @AllowPendingPassword()
  async logout(@CurrentUser() user: AuthUser, @Req() req: AppRequest, @Res({ passthrough: true }) res: Response) {
    await this.auth.logout(user, req);
    res.clearCookie(config.session.cookieName, { path: '/api' });
  }

  @Get('me')
  @AllowPendingPassword()
  async me(@CurrentUser() user: AuthUser) {
    return publicUser(await this.db.user.findUniqueOrThrow({ where: { id: user.id }, include: { store: true } }));
  }

  @Post('password')
  @HttpCode(200)
  @Audit('-')
  @AllowPendingPassword()
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  changePassword(@CurrentUser() user: AuthUser, @Body() dto: ChangePasswordDto, @Req() req: AppRequest) {
    return this.auth.changePassword(user, dto, req);
  }
}

@Module({
  imports: [AuditModule],
  providers: [AuthService, AuthGuard],
  controllers: [AuthController],
  exports: [AuthService, AuthGuard],
})
export class AuthModule {}
