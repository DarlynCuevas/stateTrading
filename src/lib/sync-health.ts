import { isFuturesMarketOpen } from "./trading-day";

/** El sincronizador sube cada 60 min por defecto: a partir de 90 se ha saltado al menos una subida. */
export const SYNC_LATE_AFTER_MIN = 90;

export type SyncHealth = "ok" | "late" | "closed" | "unknown";

export function getSyncHealth(lastSync: string | null, now: Date = new Date()): SyncHealth {
  if (!isFuturesMarketOpen(now)) return "closed";
  if (!lastSync) return "late";
  const minutes = (now.getTime() - new Date(lastSync).getTime()) / 60000;
  return minutes > SYNC_LATE_AFTER_MIN ? "late" : "ok";
}

/** 95 min → "1 h", 3 días → "3 d" */
export function formatElapsed(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60000));
  if (minutes < 1) return "menos de 1 min";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours} h` : `${Math.floor(hours / 24)} d`;
}
