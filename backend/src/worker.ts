/**
 * Worker de surveillance : suit chez ASTEN les bons vérifiés en magasin et lève les anomalies (bon vérifié
 * utilisable puis utilisé en caisse ASTEN, bon utilisé rouvert ou clôturé autrement, date de fin modifiée…),
 * envoie les alertes et surveille la liaison avec ASTEN. Il n'écrit jamais chez ASTEN.
 *
 *  - synchronisation incrémentale (ASTEN_SYNC_INTERVAL_SECONDS) : NP modifiés depuis le dernier passage (updated_at_0),
 *    avec chevauchement de sécurité ; seuls les bons suivis sont traités ;
 *  - contrôle tournant : chaque bon vérifié depuis moins de WATCH_DAYS jours est relu au moins toutes les
 *    ASTEN_FULL_SYNC_HOURS heures, par lots de 100 (filet de sécurité) ;
 *  - file d'alertes (e-mail, webhook) toutes les 15 s.
 */
import { writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { PrismaClient } from '@prisma/client';
import pino from 'pino';
import { isStale, readSyncHealthRecord, syncAlertMinutes, SyncHealthRecord, writeSyncHealthRecord } from './monitoring';
import { configuredChannels, enqueueAlert, NOTIFICATION_GIVE_UP_MS, notificationBackoffMs, sendAlert, syncDownAlert, syncUpAlert } from './notify';
import { acceptedNpTypes, AstenClient, astenClientFromEnv } from './rpos/client';
import { choiceValue, Np } from './rpos/np';
import { observe, Source } from './tracking';

const env = (name: string, fallback: string) => process.env[name]?.trim() || fallback;
const log = pino({ name: 'worker', level: env('LOG_LEVEL', 'info') });
const db = new PrismaClient();
const syncIntervalMs = Number(env('ASTEN_SYNC_INTERVAL_SECONDS', '60')) * 1000;
const syncOverlapMs = Number(env('ASTEN_SYNC_OVERLAP_MINUTES', '5')) * 60000;
const fullSyncMs = Number(env('ASTEN_FULL_SYNC_HOURS', '6')) * 3600000;
const watchDays = Number(env('WATCH_DAYS', '30'));
const HEARTBEAT = '/tmp/worker-heartbeat';
const SYNC_CURSOR = 'asten.np.updated_since';
const types = acceptedNpTypes();
let stopping = false;
let asten: AstenClient;

const isAccepted = (np: Np) => !Number(np.deleted_at ?? 0) && types.includes(choiceValue(np.np_type) ?? -1);

/**
 * Applique l'état ASTEN à un lot de bons suivis. Un bon absent du lot est confirmé par une recherche directe avant
 * d'être déclaré introuvable ; une référence en double n'est pas tranchée (alerte levée à la vérification).
 */
async function apply(references: string[], nps: Np[], source: Source, now: Date, confirmMissing: boolean) {
  const byReference = new Map<string, Np[]>();
  for (const np of nps.filter(isAccepted)) byReference.set(np.reference, [...(byReference.get(np.reference) ?? []), np]);
  const unchanged: string[] = [];
  let changed = 0;
  for (const reference of references) {
    let candidates = byReference.get(reference) ?? [];
    if (!candidates.length && confirmMissing) candidates = (await asten.findByReference(reference)).filter(isAccepted);
    if (candidates.length > 1) {
      unchanged.push(reference);
      continue;
    }
    if (await observe(db, reference, candidates[0] ?? null, { source, now })) changed += 1;
    else unchanged.push(reference);
  }
  if (unchanged.length) await db.trackedVoucher.updateMany({ where: { reference: { in: unchanged } }, data: { syncedAt: now } });
  return changed;
}

async function incrementalSync() {
  const startedAt = new Date();
  const cursor = await db.syncState.findUnique({ where: { key: SYNC_CURSOR } });
  const since = cursor ? new Date(new Date(cursor.value).getTime() - syncOverlapMs) : new Date(startedAt.getTime() - 86400000);
  const nps: Np[] = [];
  let truncated = false;
  for (const type of types) {
    const page = await asten.npsUpdatedSince(since, type);
    truncated ||= !!page.truncated;
    nps.push(...page);
  }
  const references = [...new Set(nps.map((np) => np.reference))];
  let changed = 0;
  for (let i = 0; i < references.length; i += 1000) {
    const chunk = references.slice(i, i + 1000);
    const tracked = await db.trackedVoucher.findMany({ where: { reference: { in: chunk } }, select: { reference: true } });
    if (tracked.length) changed += await apply(tracked.map((row) => row.reference), nps, 'synchronisation', startedAt, false);
  }
  // Liste incomplète (limite de pages atteinte) : le curseur n'avance pas, la même période est relue au cycle suivant.
  if (truncated) {
    log.warn({ since: since.toISOString(), read: nps.length }, 'Synchronisation incomplète (trop de NP modifiés) : curseur conservé');
    return;
  }
  await db.syncState.upsert({
    where: { key: SYNC_CURSOR }, create: { key: SYNC_CURSOR, value: startedAt.toISOString() }, update: { value: startedAt.toISOString() },
  });
  if (nps.length) log.debug({ since: since.toISOString(), modifiedAtAsten: nps.length, changed }, 'Synchronisation incrémentale');
}

async function rotatingSweep() {
  const now = new Date();
  const tracked = await db.trackedVoucher.findMany({
    where: {
      lastCheckedAt: { gte: new Date(now.getTime() - watchDays * 86400000) },
      OR: [{ syncedAt: null }, { syncedAt: { lt: new Date(now.getTime() - fullSyncMs) } }],
    },
    orderBy: { syncedAt: { sort: 'asc', nulls: 'first' } },
    take: 100,
    select: { reference: true },
  });
  if (!tracked.length) return;
  const references = tracked.map((row) => row.reference);
  const nps = await asten.npsByReference(references);
  const changed = await apply(references, nps, 'controle', now, true);
  if (changed) log.info({ checked: references.length, changed }, 'Contrôle tournant');
}

/* ---------- Santé de la liaison ASTEN ---------- */

let health: SyncHealthRecord;

async function recordSyncResult(error: unknown) {
  const now = new Date();
  if (!error) {
    if (health.alerted) await enqueueAlert(db, syncUpAlert({ downSince: health.failingSince ? new Date(health.failingSince) : null }));
    if (health.failingSince) log.info({ failingSince: health.failingSince }, 'Liaison ASTEN rétablie');
    health = { ...health, lastSuccessAt: now.toISOString(), failingSince: null, alerted: false };
  } else {
    const message = error instanceof Error ? error.message : String(error);
    health = { ...health, lastErrorAt: now.toISOString(), lastError: message.slice(0, 500), failingSince: health.failingSince ?? now.toISOString() };
    const minutes = syncAlertMinutes();
    if (!health.alerted && isStale(health, now, minutes)) {
      health.alerted = true;
      log.error({ lastSuccessAt: health.lastSuccessAt, error: message }, `Liaison ASTEN interrompue depuis plus de ${minutes} min`);
      await enqueueAlert(db, syncDownAlert({ lastSuccessAt: health.lastSuccessAt ? new Date(health.lastSuccessAt) : null, lastError: health.lastError, minutes }));
    }
  }
  await writeSyncHealthRecord(db, health);
}

/* ---------- Envoi des alertes ---------- */

async function deliverNotifications() {
  const due = await db.notification.findMany({ where: { status: 'PENDING', nextAttempt: { lte: new Date() } }, orderBy: { id: 'asc' }, take: 20 });
  for (const notification of due) {
    const attempts = notification.attempts + 1;
    try {
      await sendAlert(notification);
      await db.notification.update({ where: { id: notification.id }, data: { status: 'SENT', attempts, sentAt: new Date(), lastError: null } });
      log.info({ id: notification.id.toString(), channel: notification.channel, kind: notification.kind }, 'Alerte envoyée');
    } catch (error) {
      const message = (error instanceof Error ? error.message : String(error)).slice(0, 500);
      const giveUp = Date.now() - notification.createdAt.getTime() > NOTIFICATION_GIVE_UP_MS;
      await db.notification.update({
        where: { id: notification.id },
        data: { attempts, lastError: message, status: giveUp ? 'FAILED' : 'PENDING', nextAttempt: new Date(Date.now() + notificationBackoffMs(attempts)) },
      });
      log.warn({ id: notification.id.toString(), channel: notification.channel, attempts, error: message, giveUp }, 'Envoi d’alerte impossible');
    }
  }
}

function heartbeat() {
  try { writeFileSync(HEARTBEAT, String(Date.now())); } catch { /* le contrôle de santé signalera le problème */ }
}

/** Boucles indépendantes : la synchronisation et le contrôle tournant n'attendent pas l'envoi des alertes. */
async function syncLoop() {
  let lastIncremental = 0;
  let lastSweep = 0;
  while (!stopping) {
    heartbeat();
    try {
      if (Date.now() - lastIncremental >= syncIntervalMs) {
        lastIncremental = Date.now();
        const failure = await incrementalSync().then(() => null, (error: unknown) => error ?? new Error('Erreur inconnue'));
        if (failure) log.warn({ err: failure }, 'Synchronisation incrémentale impossible');
        else pingHeartbeat();
        await recordSyncResult(failure).catch((error) => log.error({ err: error }, 'Enregistrement de l’état de la liaison impossible'));
      }
      if (Date.now() - lastSweep >= 10000) {
        lastSweep = Date.now();
        await rotatingSweep().catch((error) => log.warn({ err: error }, 'Contrôle tournant impossible'));
      }
    } catch (error) {
      log.error({ err: error }, 'Erreur de la boucle de synchronisation');
    }
    await delay(1000);
  }
}

/**
 * Signal de vie externe (HEARTBEAT_URL : Healthchecks, Uptime Kuma « push », etc.), envoyé après une
 * synchronisation réussie, au plus une fois par minute. Si le serveur, le worker ou la liaison ASTEN
 * s'arrête, le signal cesse et le service de surveillance prévient l'équipe : c'est la seule alerte
 * possible quand toute la machine est tombée.
 */
let lastHeartbeatPing = 0;
function pingHeartbeat() {
  const url = env('HEARTBEAT_URL', '');
  if (!url || Date.now() - lastHeartbeatPing < 60000) return;
  lastHeartbeatPing = Date.now();
  fetch(url, { signal: AbortSignal.timeout(10000) })
    .then((response) => { if (!response.ok) log.warn({ status: response.status }, 'Signal de vie refusé'); })
    .catch((error: unknown) => log.warn({ err: error }, 'Signal de vie impossible'));
}

async function notifyLoop() {
  while (!stopping) {
    await deliverNotifications().catch((error) => log.error({ err: error }, 'Traitement de la file d’alertes impossible'));
    await delay(15000);
  }
}

async function run() {
  asten = astenClientFromEnv();
  log.info({ astenUrl: env('ASTEN_URL', 'http://asten:3001'), npPath: env('ASTEN_NP_PATH', 'api_loy/np'), types, syncIntervalMs, fullSyncMs, watchDays }, 'Worker démarré');
  const previous = await readSyncHealthRecord(db);
  health = {
    workerStartedAt: new Date().toISOString(), lastSuccessAt: previous?.lastSuccessAt ?? null, lastErrorAt: previous?.lastErrorAt ?? null,
    lastError: previous?.lastError ?? null, failingSince: previous?.failingSince ?? null, alerted: previous?.alerted ?? false,
  };
  await writeSyncHealthRecord(db, health);
  const channels = configuredChannels();
  if (!channels.email && !channels.webhook) log.warn('Aucun canal d’alerte configuré (SMTP_HOST + ALERT_EMAILS, ou ALERT_WEBHOOK_URL) : les alertes restent visibles dans l’application uniquement');
  await Promise.all([syncLoop(), notifyLoop()]);
  await db.$disconnect();
  log.info('Worker arrêté proprement');
}

for (const signal of ['SIGTERM', 'SIGINT'] as const) process.on(signal, () => { stopping = true; });
run().catch((error) => {
  log.fatal({ err: error }, 'Arrêt du worker');
  process.exit(1);
});
