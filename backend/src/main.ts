import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { ForbiddenException, Module, ValidationPipe } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR, NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import cookieParser from 'cookie-parser';
import type { NextFunction, Request, Response } from 'express';
import helmet from 'helmet';
import { Logger, LoggerModule } from 'nestjs-pino';
import { AnomaliesModule } from './anomalies';
import { AuditInterceptor, AuditModule } from './audit';
import { AuthGuard, AuthModule } from './auth';
import { AllExceptionsFilter } from './common/http';
import { config } from './config';
import { DashboardModule } from './dashboard';
import { FinanceModule } from './finance';
import { PrismaModule } from './prisma.service';
import { StoresModule } from './stores';
import { UsersModule } from './users';
import { ImportsModule } from './imports';
import { VerificationsModule } from './verifications';

@Module({
  imports: [
    LoggerModule.forRoot({
      pinoHttp: {
        level: config.logLevel,
        genReqId: (req, res) => {
          const existing = req.headers['x-request-id'];
          const id = typeof existing === 'string' && /^[\w-]{8,64}$/.test(existing) ? existing : randomUUID();
          res.setHeader('X-Request-Id', id);
          return id;
        },
        redact: ['req.headers.cookie', 'res.headers["set-cookie"]', 'req.headers.authorization'],
        autoLogging: { ignore: (req) => req.url === '/api/health' },
        customProps: (req) => ({ userId: (req as Request & { user?: { id: string } }).user?.id }),
      },
    }),
    ThrottlerModule.forRoot([{ ttl: 60000, limit: 600 }]),
    PrismaModule,
    AuditModule,
    AuthModule,
    UsersModule,
    ImportsModule,
    VerificationsModule,
    DashboardModule, FinanceModule,
    StoresModule,
    AnomaliesModule,
  ],
  providers: [
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useExisting: AuthGuard },
    { provide: APP_INTERCEPTOR, useExisting: AuditInterceptor },
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
  ],
})
class AppModule {}

/**
 * Protection CSRF : toute requête qui modifie des données doit porter l'en-tête X-Requested-With,
 * qu'un formulaire d'un autre site ne peut pas ajouter sans requête préalable CORS (refusée).
 */
function csrf(req: Request, _res: Response, next: NextFunction) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method) || req.headers['x-requested-with'] === 'XMLHttpRequest') return next();
  next(new ForbiddenException('Requête refusée (en-tête X-Requested-With manquant).'));
}

async function start() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bufferLogs: true });
  app.useLogger(app.get(Logger));
  // Intermédiaires de confiance devant l'API : nginx (1), plus le proxy HTTPS en production (2).
  app.set('trust proxy', Number(process.env.TRUST_PROXY_HOPS?.trim() || 1));
  app.disable('x-powered-by');
  app.use(helmet({ contentSecurityPolicy: false }));
  app.use(cookieParser());
  app.use(csrf);
  app.setGlobalPrefix('api');
  app.useBodyParser('json', { limit: '100kb' });
  app.useGlobalPipes(new ValidationPipe({
    whitelist: true, forbidNonWhitelisted: true, transform: true,
    transformOptions: { enableImplicitConversion: false },
  }));
  app.enableShutdownHooks();

  if (config.swagger) {
    const document = SwaggerModule.createDocument(app, new DocumentBuilder()
      .setTitle('Digital Vouchers Control — API')
      .setDescription('Authentification par cookie de session. Les requêtes qui modifient des données exigent l’en-tête X-Requested-With: XMLHttpRequest.')
      .setVersion('1.0.0')
      .addCookieAuth(config.session.cookieName)
      .build());
    SwaggerModule.setup('api/docs', app, document);
  }

  await app.listen(config.port, '0.0.0.0');
}
void start();
