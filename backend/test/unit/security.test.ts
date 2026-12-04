import { afterEach, describe, expect, it, vi } from 'vitest';
import { sanitize } from '../../src/audit';
import { hashPassword, passwordProblem, sha256, temporaryPassword, verifyPassword } from '../../src/common/password';
import { isStale } from '../../src/monitoring';
import { anomalyAlert, configuredChannels, notificationBackoffMs, shouldNotify } from '../../src/notify';

afterEach(() => vi.unstubAllEnvs());

describe('mots de passe', () => {
  it('hache et vérifie', async () => {
    const hash = await hashPassword('Correct horse 42');
    expect(hash.startsWith('scrypt$')).toBe(true);
    expect(await verifyPassword('Correct horse 42', hash)).toBe(true);
    expect(await verifyPassword('Mauvais mot 42', hash)).toBe(false);
    expect(await verifyPassword('x', 'format-inconnu')).toBe(false);
  });

  it('applique la politique de mot de passe', () => {
    expect(passwordProblem('court1')).toMatch(/12 caractères/);
    expect(passwordProblem('sanschiffresici')).toMatch(/chiffre/);
    expect(passwordProblem('Acceptable2026')).toBeNull();
    for (let i = 0; i < 50; i++) expect(passwordProblem(temporaryPassword())).toBeNull();
    expect(sha256('abc')).toHaveLength(64);
  });
});

describe('journal d’activité', () => {
  it('masque les secrets et tronque les valeurs longues', () => {
    expect(sanitize({ email: 'a@b.c', password: 'x', nested: { newPassword: 'y', token: 'z' } }))
      .toEqual({ email: 'a@b.c', password: '[masqué]', nested: { newPassword: '[masqué]', token: '[masqué]' } });
    expect((sanitize('a'.repeat(600)) as string).length).toBe(501);
  });
});

describe('alertes et surveillance', () => {
  it('liaison interrompue au-delà du seuil (à partir du démarrage si aucune réussite)', () => {
    const now = new Date('2026-12-04T10:00:00Z');
    expect(isStale({ lastSuccessAt: '2026-12-04T09:55:00Z', workerStartedAt: '2026-12-04T08:00:00Z' }, now, 10)).toBe(false);
    expect(isStale({ lastSuccessAt: '2026-12-04T09:45:00Z', workerStartedAt: '2026-12-04T08:00:00Z' }, now, 10)).toBe(true);
    expect(isStale({ lastSuccessAt: null, workerStartedAt: '2026-12-04T09:55:00Z' }, now, 10)).toBe(false);
  });

  it('canaux, gravité minimale et délais de relance', () => {
    vi.stubEnv('SMTP_HOST', '');
    vi.stubEnv('ALERT_WEBHOOK_URL', 'https://hooks.example.test/x');
    expect(configuredChannels()).toEqual({ email: false, webhook: true });
    expect(shouldNotify('HIGH')).toBe(true);
    expect(shouldNotify('MEDIUM')).toBe(false);
    vi.stubEnv('ALERT_MIN_SEVERITY', 'MEDIUM');
    expect(shouldNotify('MEDIUM')).toBe(true);
    expect([1, 2, 3, 10].map(notificationBackoffMs)).toEqual([60000, 120000, 240000, 3600000]);
  });

  it('rédige un message d’alerte lisible', () => {
    vi.stubEnv('APP_URL', 'https://dvc.example.test/');
    const alert = anomalyAlert({
      subject: 'ref:R1', reference: 'R1', kind: 'REUSE_ATTEMPT', severity: 'HIGH', fingerprint: 'reuse|x', detail: 'Tentative de réutilisation.',
    }, { amount: 15000, storeName: 'Magasin A', anomalyId: '42' });
    expect(alert.subject).toBe('[ALERTE Digital Vouchers Control] Tentative de réutilisation d’un bon déjà utilisé — R1 (15 000 FCFA)');
    expect(alert.body).toContain('Magasin : Magasin A');
    expect(alert.body).toContain('https://dvc.example.test/anomalies?id=42');
  });
});
