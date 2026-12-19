/**
 * Utilidades de fecha para futuros (CME).
 *
 * La sesión de futuros abre a las 17:00 de Chicago y cierra a las 16:00 del día siguiente,
 * es decir, de 00:00 a 23:00 en Madrid (23:00 a 22:00 en las semanas en que el cambio de
 * hora de EE. UU. y Europa no coincide). Esa sesión pertenece al día que empieza, así que
 * el "día de trading" es la fecha de Chicago tras sumar 7 horas. Así no depende del UTC
 * ni de la zona horaria del navegador.
 */

export const MARKET_TIMEZONE = "Europe/Madrid";
const CME_TIMEZONE = "America/Chicago";
const SESSION_SHIFT_MS = 7 * 60 * 60 * 1000; // 17:00 Chicago → 00:00 del día siguiente

const cmeDateFmt = new Intl.DateTimeFormat("en-CA", {
  timeZone: CME_TIMEZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

const madridPartsFmt = new Intl.DateTimeFormat("en-GB", {
  timeZone: MARKET_TIMEZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function toDate(value: string | number | Date | null | undefined): Date | null {
  if (value === null || value === undefined || value === "") return null;
  const d = value instanceof Date ? value : new Date(value);
  return isNaN(d.getTime()) ? null : d;
}

/** Día de trading (AAAA-MM-DD) al que pertenece un instante. "" si la fecha no es válida. */
export function tradingDayKey(value: string | number | Date | null | undefined): string {
  const d = toDate(value);
  if (!d) return "";
  return cmeDateFmt.format(new Date(d.getTime() + SESSION_SHIFT_MS));
}

/** Día de trading en curso. */
export function currentTradingDayKey(): string {
  return tradingDayKey(new Date());
}

const cmeClockFmt = new Intl.DateTimeFormat("en-US", {
  timeZone: CME_TIMEZONE,
  weekday: "short",
  hour: "2-digit",
  hourCycle: "h23",
});

/** ¿Está abierto el mercado de futuros? Domingo 17:00 a viernes 16:00 de Chicago, con pausa diaria de 16:00 a 17:00. No tiene en cuenta festivos. */
export function isFuturesMarketOpen(now: Date = new Date()): boolean {
  const parts = cmeClockFmt.formatToParts(now);
  const weekday = parts.find((x) => x.type === "weekday")!.value;
  const hour = Number(parts.find((x) => x.type === "hour")!.value);
  if (weekday === "Sat") return false;
  if (weekday === "Sun") return hour >= 17;
  if (weekday === "Fri") return hour < 16;
  return hour !== 16;
}

/** Fecha corta en hora de Madrid: "18 dic, 16:10". */
export function formatTradeTime(value: string | number | Date | null | undefined): string {
  const d = toDate(value);
  if (!d) return "-";
  const day = d.toLocaleDateString("es-ES", { timeZone: MARKET_TIMEZONE, day: "numeric", month: "short" });
  const time = d.toLocaleTimeString("es-ES", { timeZone: MARKET_TIMEZONE, hour: "2-digit", minute: "2-digit" });
  return `${day}, ${time}`;
}

/** Día de la semana (0 = domingo … 6 = sábado) de una clave AAAA-MM-DD. */
export function weekdayOfDayKey(dayKey: string): number {
  return new Date(`${dayKey}T12:00:00Z`).getUTCDay();
}

export interface MadridParts {
  year: number;
  month: number; // 1-12
  day: number;
  hour: number;
  minute: number;
  dateKey: string; // AAAA-MM-DD en Madrid
}

/** Fecha y hora de un instante en Madrid, independientemente de la zona del navegador. */
export function madridParts(value: string | number | Date | null | undefined): MadridParts | null {
  const d = toDate(value);
  if (!d) return null;
  const parts: Record<string, string> = {};
  for (const p of madridPartsFmt.formatToParts(d)) parts[p.type] = p.value;
  const year = Number(parts.year);
  const month = Number(parts.month);
  const day = Number(parts.day);
  return {
    year,
    month,
    day,
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    dateKey: `${parts.year}-${parts.month}-${parts.day}`,
  };
}

/** Fecha de hoy en Madrid (AAAA-MM-DD), para valores por defecto de formularios. */
export function madridTodayKey(): string {
  return madridParts(new Date())!.dateKey;
}
