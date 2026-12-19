export interface EconomicEvent {
  id: string;
  title: string;
  currency: string;
  impact: "HIGH" | "MEDIUM" | "LOW";
  dateTime: string; // ISO string
  timeFormatted: string; // "14:30"
  forecast?: string;
  previous?: string;
  description: string;
}

/** Norma de trading: no operar ±15 min alrededor de las noticias. */
export const NEWS_RISK_WINDOW_MIN = 15;

/**
 * Obtiene las noticias de hoy y calcula el estado y tiempo restante
 */
export function getTodayNewsStatus(
  events: EconomicEvent[],
  referenceDate: Date = new Date()
) {
  // Fecha local YYYY-MM-DD
  const year = referenceDate.getFullYear();
  const month = String(referenceDate.getMonth() + 1).padStart(2, "0");
  const day = String(referenceDate.getDate()).padStart(2, "0");
  const todayStr = `${year}-${month}-${day}`;

  const todayEvents = events.filter((e) => {
    const eventDateStr = e.dateTime.slice(0, 10);
    return eventDateStr === todayStr && (e.impact === "HIGH" || !e.impact);
  });

  const nowMs = referenceDate.getTime();

  // Encontrar la próxima noticia más cercana
  const upcomingEvents = todayEvents.filter((e) => new Date(e.dateTime).getTime() >= nowMs - NEWS_RISK_WINDOW_MIN * 60 * 1000);
  const nextEvent = upcomingEvents[0] || null;

  let minutesToNext: number | null = null;
  let isImminent = false;
  let isInHighRiskWindow = false;

  if (nextEvent) {
    const eventMs = new Date(nextEvent.dateTime).getTime();
    const diffMs = eventMs - nowMs;
    minutesToNext = Math.round(diffMs / 60000);

    isInHighRiskWindow = Math.abs(minutesToNext) <= NEWS_RISK_WINDOW_MIN;
    // Inminente: menos de 60 minutos
    isImminent = minutesToNext > 0 && minutesToNext <= 60;
  }

  return {
    todayEvents,
    nextEvent,
    minutesToNext,
    isImminent,
    isInHighRiskWindow,
  };
}
