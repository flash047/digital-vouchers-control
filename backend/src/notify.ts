/**
 * Alertes envoyées hors de l'application (e-mail SMTP, webhook) : anomalies graves et interruption de la
 * synchronisation ASTEN. Chaque alerte est mise en file (table Notification, une ligne par canal) puis envoyée
 * par le worker, avec relances : une panne SMTP ne fait perdre aucune alerte. Sans canal configuré, l'alerte est
 * enregistrée comme « SKIPPED » (elle reste visible dans l'application).
 */
import { PrismaClient } from '@prisma/client';
import nodemailer from 'nodemailer';
import type { AnomalyDraft, Severity } from './rules';

const env = (name: string) => process.env[name]?.trim() || '';

export type AlertChannels = { email: boolean; webhook: boolean };

export function configuredChannels(): AlertChannels {
  return {
    email: !!(env('SMTP_HOST') && env('ALERT_EMAILS')),
    webhook: !!env('ALERT_WEBHOOK_URL'),
  };
}

export type Alert = { kind: 'anomaly' | 'sync.down' | 'sync.up'; subject: string; body: string };

type Db = Pick<PrismaClient, 'notification'>;

/** Met une alerte en file, une ligne par canal configuré. */
export async function enqueueAlert(db: Db, alert: Alert) {
  const channels = configuredChannels();
  const rows = [
    ...(channels.email ? ['email'] : []),
    ...(channels.webhook ? ['webhook'] : []),
  ].map((channel) => ({ ...alert, channel }));
  if (!rows.length) {
    await db.notification.create({ data: { ...alert, channel: 'none', status: 'SKIPPED', lastError: 'Aucun canal d’alerte configuré (SMTP_HOST + ALERT_EMAILS, ou ALERT_WEBHOOK_URL).' } });
    return;
  }
  await db.notification.createMany({ data: rows });
}

const SEVERITY_RANK: Record<Severity, number> = { HIGH: 3, MEDIUM: 2, LOW: 1 };

/** Gravité minimale envoyée hors de l'application (ALERT_MIN_SEVERITY, HIGH par défaut). */
export function shouldNotify(severity: Severity): boolean {
  const min = (env('ALERT_MIN_SEVERITY').toUpperCase() || 'HIGH') as Severity;
  return SEVERITY_RANK[severity] >= (SEVERITY_RANK[min] ?? 3);
}

/** Délai avant la prochaine tentative : 1, 2, 4… minutes, plafonné à 1 h. */
export const notificationBackoffMs = (attempt: number) => Math.min(60, 2 ** Math.max(0, attempt - 1)) * 60000;

/** Abandon après 48 h de tentatives (l'alerte reste visible dans l'application). */
export const NOTIFICATION_GIVE_UP_MS = 48 * 3600000;

let transport: ReturnType<typeof nodemailer.createTransport> | undefined;

function mailer() {
  transport ??= nodemailer.createTransport({
    host: env('SMTP_HOST'),
    port: Number(env('SMTP_PORT') || 587),
    secure: env('SMTP_SECURE') === 'true',
    auth: env('SMTP_USER') ? { user: env('SMTP_USER'), pass: env('SMTP_PASSWORD') } : undefined,
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 20000,
  });
  return transport;
}

/** Envoie une alerte sur son canal ; lève une erreur en cas d'échec (le worker relance). */
export async function sendAlert(notification: { channel: string; subject: string; body: string }) {
  if (notification.channel === 'email') {
    await mailer().sendMail({
      from: env('SMTP_FROM') || env('SMTP_USER') || 'dvc@localhost',
      to: env('ALERT_EMAILS').split(',').map((address) => address.trim()).filter(Boolean),
      subject: notification.subject,
      text: notification.body,
    });
    return;
  }
  if (notification.channel === 'webhook') {
    // Format { text } : Slack, Mattermost, Google Chat, ancien connecteur Teams (les Workflows Teams attendent une Adaptive Card).
    const response = await fetch(env('ALERT_WEBHOOK_URL'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: `**${notification.subject}**\n\n${notification.body}`, subject: notification.subject, body: notification.body }),
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new Error(`Webhook : HTTP ${response.status}`);
    return;
  }
  throw new Error(`Canal inconnu : ${notification.channel}`);
}

/* ---------- Rédaction des messages ---------- */

export const KIND_LABEL: Record<AnomalyDraft['kind'], string> = {
  REUSE_ATTEMPT: 'Tentative de réutilisation d’un bon déjà utilisé',
  BLOCKED_PRESENTED: 'Bon désactivé présenté en magasin',
  MULTI_STORE_CHECK: 'Même bon vérifié dans plusieurs magasins',
  REPEATED_CHECK: 'Bon vérifié de nombreuses fois',
  UNKNOWN_BURST: 'Série de références inconnues',
  DUPLICATE_REFERENCE: 'Référence en double chez ASTEN',
  USED_AFTER_CHECK: 'Bon utilisé en caisse ASTEN après vérification en magasin',
  USED_NP_REOPENED: 'Bon utilisé rouvert chez ASTEN',
  USED_NP_CHANGED: 'Utilisation d’un bon modifiée chez ASTEN',
  EXPIRY_CHANGED: 'Date de fin modifiée chez ASTEN',
  USED_AFTER_EXPIRY: 'Bon utilisé après sa date de fin',
  NOT_ALLOWED_PRESENTED: 'Bon présenté dans un magasin non autorisé',
  REDEEM_REFUSED: 'Tentative de brûler un bon non utilisable',
  REDEEM_UNCONFIRMED: 'Bon brûlé non confirmé par ASTEN',
};

const SEVERITY_LABEL: Record<Severity, string> = { HIGH: 'grave', MEDIUM: 'à surveiller', LOW: 'information' };

const fcfa = (amount: number) => `${new Intl.NumberFormat('fr-FR').format(amount).replace(/\s/g, ' ')} FCFA`;
const when = (date: Date | string | null | undefined) => date
  ? new Intl.DateTimeFormat('fr-FR', { dateStyle: 'short', timeStyle: 'medium', timeZone: 'Africa/Abidjan' }).format(new Date(date))
  : '—';
const link = (path: string) => env('APP_URL') ? `${env('APP_URL').replace(/\/$/, '')}${path}` : null;

export function anomalyAlert(draft: AnomalyDraft, extra: { amount: number | null; storeName: string | null; anomalyId: string }): Alert {
  const label = KIND_LABEL[draft.kind];
  const url = link(`/anomalies?id=${extra.anomalyId}`);
  return {
    kind: 'anomaly',
    subject: `[ALERTE Digital Vouchers Control] ${label}${draft.reference ? ` — ${draft.reference}` : ''}${extra.amount ? ` (${fcfa(extra.amount)})` : ''}`,
    body: [
      `${label} (${SEVERITY_LABEL[draft.severity]}).`,
      '',
      ...(draft.reference ? [`Bon : ${draft.reference}`] : []),
      ...(extra.amount ? [`Montant : ${fcfa(extra.amount)}`] : []),
      ...(extra.storeName ? [`Magasin : ${extra.storeName}`] : []),
      '',
      draft.detail,
      '',
      'À traiter dans le module Anomalies de Digital Vouchers Control.',
      ...(url ? ['', url] : []),
    ].join('\n'),
  };
}

export function syncDownAlert(input: { lastSuccessAt: Date | null; lastError: string | null; minutes: number }): Alert {
  const url = link('/');
  return {
    kind: 'sync.down',
    subject: `[ALERTE Digital Vouchers Control] Liaison ASTEN interrompue depuis plus de ${input.minutes} min`,
    body: [
      `La surveillance des bons auprès d’ASTEN échoue depuis plus de ${input.minutes} minutes.`,
      'Pendant l’interruption, les vérifications en magasin affichent « état non confirmé » et les réutilisations ne sont pas détectées.',
      '',
      `Dernière synchronisation réussie : ${when(input.lastSuccessAt)}`,
      `Dernière erreur : ${input.lastError ?? '—'}`,
      ...(url ? ['', `Application : ${url}`] : []),
    ].join('\n'),
  };
}

export function syncUpAlert(input: { downSince: Date | null }): Alert {
  return {
    kind: 'sync.up',
    subject: '[Digital Vouchers Control] Liaison ASTEN rétablie',
    body: `La liaison avec ASTEN fonctionne de nouveau (interrompue depuis le ${when(input.downSince)}). Les bons modifiés pendant l’interruption sont rattrapés automatiquement.`,
  };
}
