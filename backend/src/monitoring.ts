/**
 * Santé de la synchronisation ASTEN. Le worker enregistre chaque réussite et chaque échec (table SyncState) ;
 * l'API en déduit si la synchronisation est interrompue. Le calcul se fait à la lecture : un worker arrêté,
 * qui n'écrit plus rien, est donc lui aussi signalé.
 */
import { PrismaClient } from '@prisma/client';

export const SYNC_HEALTH_KEY = 'asten.sync.health';

export type SyncHealthRecord = {
  workerStartedAt: string;
  lastSuccessAt: string | null;
  lastErrorAt: string | null;
  lastError: string | null;
  /** Début de la série d'échecs en cours (null si la dernière synchronisation a réussi). */
  failingSince: string | null;
  /** Alerte « synchronisation interrompue » déjà envoyée pour la série d'échecs en cours. */
  alerted: boolean;
};

export type SyncHealth = {
  lastSuccessAt: string | null;
  lastErrorAt: string | null;
  lastError: string | null;
  stale: boolean;
  thresholdMinutes: number;
};

export const syncAlertMinutes = () => Number(process.env.ASTEN_SYNC_ALERT_MINUTES?.trim() || 10);

/** Interrompue si aucune réussite (ou démarrage du worker, à défaut) depuis plus du seuil. */
export function isStale(record: Pick<SyncHealthRecord, 'lastSuccessAt' | 'workerStartedAt'>, now: Date, thresholdMinutes: number) {
  const reference = record.lastSuccessAt ?? record.workerStartedAt;
  return now.getTime() - new Date(reference).getTime() > thresholdMinutes * 60000;
}

export async function readSyncHealthRecord(db: Pick<PrismaClient, 'syncState'>): Promise<SyncHealthRecord | null> {
  const row = await db.syncState.findUnique({ where: { key: SYNC_HEALTH_KEY } });
  if (!row) return null;
  try { return JSON.parse(row.value) as SyncHealthRecord; } catch { return null; }
}

export async function writeSyncHealthRecord(db: Pick<PrismaClient, 'syncState'>, record: SyncHealthRecord) {
  const value = JSON.stringify(record);
  await db.syncState.upsert({ where: { key: SYNC_HEALTH_KEY }, create: { key: SYNC_HEALTH_KEY, value }, update: { value } });
}

/** État présenté dans l'application ; null tant que le worker n'a jamais tourné. */
export async function syncHealth(db: Pick<PrismaClient, 'syncState'>, now = new Date()): Promise<SyncHealth | null> {
  const record = await readSyncHealthRecord(db);
  if (!record) return null;
  const thresholdMinutes = syncAlertMinutes();
  return {
    lastSuccessAt: record.lastSuccessAt,
    lastErrorAt: record.lastErrorAt,
    lastError: record.lastError,
    stale: isStale(record, now, thresholdMinutes),
    thresholdMinutes,
  };
}
