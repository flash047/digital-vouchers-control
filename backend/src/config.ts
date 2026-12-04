function int(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) throw new Error(`${name} doit être un entier positif.`);
  return value;
}

function bool(name: string, fallback: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  return raw === 'true' || raw === '1';
}

export const config = {
  port: int('PORT', 3000),
  logLevel: process.env.LOG_LEVEL ?? 'info',
  session: {
    cookieName: 'dvc_session',
    ttlHours: int('SESSION_TTL_HOURS', 10),
    idleMinutes: int('SESSION_IDLE_MINUTES', 60),
    secureCookie: bool('COOKIE_SECURE', false),
  },
  login: {
    maxFailures: int('LOGIN_MAX_FAILURES', 5),
    lockMinutes: int('LOGIN_LOCK_MINUTES', 15),
  },
  bootstrapAdmin: {
    email: process.env.ADMIN_EMAIL?.trim().toLowerCase(),
    password: process.env.ADMIN_PASSWORD,
    fullName: process.env.ADMIN_NAME?.trim() || 'Administrateur',
  },
  swagger: bool('SWAGGER_ENABLED', true),
};
