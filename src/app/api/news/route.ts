import { NextResponse } from "next/server";
import { EconomicCalendarItem, CalendarApiResponse } from "@/lib/news-types";

// Caché en memoria para no saturar la fuente externa
const CACHE_DURATION_MS = 5 * 60 * 1000; // 5 minutos
// Si la fuente falla, se sigue sirviendo el último calendario REAL durante este tiempo
const STALE_LIMIT_MS = 6 * 60 * 60 * 1000; // 6 horas
let lastGood: { calendar: EconomicCalendarItem[]; fetchedAt: number } | null = null;

// Diccionario de traducción de eventos macro comunes al español
const TRANSLATION_MAP: Record<string, { title: string; desc: string }> = {
  "core retail sales": { title: "Ventas Minoristas Subyacentes (Core)", desc: "Gasto del consumidor excluyendo vehículos. Mayor precisión en la tendencia de consumo." },
  "retail sales": { title: "Ventas Minoristas Mensuales", desc: "Indicador fundamental de consumo y gasto de los hogares en EE.UU." },
  "core cpi": { title: "IPC Subyacente", desc: "Medida clave de inflación sin alimentos ni energía." },
  "cpi": { title: "IPC / Inflación Mensual", desc: "Índice de Precios al Consumo. Volatilidad máxima." },
  "core ppi": { title: "IPP Subyacente", desc: "Precios al productor excluyendo componentes volátiles." },
  "ppi": { title: "IPP (Precios al Productor)", desc: "Inflación mayorista que anticipa presiones al consumidor." },
  "non-farm employment change": { title: "Nóminas No Agrícolas (NFP)", desc: "Informe mensual clave del empleo en EE.UU." },
  "unemployment rate": { title: "Tasa de Desempleo", desc: "Porcentaje de fuerza laboral sin empleo." },
  "federal funds rate": { title: "Tipos de Interés de la Fed (FOMC)", desc: "Decisión de política monetaria del banco central estadounidense." },
  "fomc statement": { title: "Comunicado del FOMC", desc: "Perspectivas y guía futura sobre tipos de interés." },
  "fomc press conference": { title: "Rueda de Prensa de Jerome Powell", desc: "Intervención del presidente de la Reserva Federal." },
  "advance gdp": { title: "PIB Preliminar", desc: "Primera estimación del crecimiento trimestral." },
  "gdp": { title: "PIB (Producto Interior Bruto)", desc: "Crecimiento de la economía nacional." },
  "ism manufacturing pmi": { title: "PMI Manufacturero ISM", desc: "Salud y actividad de la industria fabril." },
  "ism services pmi": { title: "PMI de Servicios ISM", desc: "Actividad del sector servicios (mayor parte del PIB)." },
  "unemployment claims": { title: "Peticiones Semanales de Subsidio por Desempleo", desc: "Solicitudes semanales de desempleo." },
  "jolts job openings": { title: "Ofertas de Empleo JOLTs", desc: "Demanda de trabajadores por parte de las empresas." },
  "crude oil inventories": { title: "Inventarios de Petróleo Crudo EIA", desc: "Reservas de crudo y derivados." },
  "consumer sentiment": { title: "Confianza del Consumidor Univ. Michigan", desc: "Sentimiento y expectativas de inflación de los hogares." },
  "ecb interest rate": { title: "Tipos de Interés del BCE", desc: "Decisión de política monetaria del Banco Central Europeo." },
};

function translateEvent(englishTitle: string): { title: string; desc: string } {
  const lower = englishTitle.toLowerCase();
  // Ordenar por longitud descendente para que las frases más específicas (ej: "core retail sales")
  // se evalúen antes que las genéricas (ej: "retail sales")
  const sortedKeys = Object.keys(TRANSLATION_MAP).sort((a, b) => b.length - a.length);
  for (const key of sortedKeys) {
    if (lower.includes(key)) {
      return { title: TRANSLATION_MAP[key].title, desc: TRANSLATION_MAP[key].desc };
    }
  }
  return { title: englishTitle, desc: "Evento macroeconómico relevante." };
}

// Al fallar la fuente, la caché de Next puede devolver el calendario de otra semana, y hoy
// parecería un día sin noticias. Se admite hasta 2 días después del último evento (fin de semana).
function coversToday(items: EconomicCalendarItem[]): boolean {
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Europe/Madrid" });
  const last = items.reduce((max, i) => (i.date > max ? i.date : max), "");
  return (Date.parse(today) - Date.parse(last)) / 86_400_000 <= 2;
}

// Fetch y adaptación del calendario macroeconómico
// Lanza un error si la fuente falla: nunca se inventan eventos.
async function fetchEconomicCalendar(): Promise<EconomicCalendarItem[]> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 3500);

  const res = await fetch("https://nfs.faireconomy.media/ff_calendar_thisweek.json", {
    signal: controller.signal,
    headers: { "User-Agent": "Mozilla/5.0" },
    next: { revalidate: 600 },
  });

  clearTimeout(timeoutId);

  if (!res.ok) throw new Error("Calendar fetch error");

  interface FfEvent {
    title: string;
    country: string;
    date: string;
    impact: string;
    forecast?: string;
    previous?: string;
  }

  const rawList: FfEvent[] = await res.json();
  const items: EconomicCalendarItem[] = [];

  for (const item of rawList) {
    // Filtrar divisas clave que afectan a índices y forex principales
    if (!["USD", "EUR", "GBP"].includes(item.country)) continue;

    let impact: EconomicCalendarItem["impact"] = "LOW";
    if (item.impact === "High") impact = "HIGH";
    else if (item.impact === "Medium") impact = "MEDIUM";
    else if (item.impact === "Holiday") impact = "HOLIDAY";

    const eventDate = new Date(item.date);
    if (isNaN(eventDate.getTime())) continue;

    // Formatear siempre en la zona horaria de España / Madrid (CET, UTC+1 / CEST, UTC+2)
    // para evitar desfases con servidores que operan en UTC
    const timeStr = eventDate.toLocaleTimeString("es-ES", {
      timeZone: "Europe/Madrid",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
    const dateStr = eventDate.toLocaleDateString("en-CA", { timeZone: "Europe/Madrid" });

    const translated = translateEvent(item.title);

    items.push({
      id: `ff-${item.date}-${item.title.replace(/\s+/g, "_")}`,
      title: translated.title,
      country: item.country,
      date: dateStr,
      time: timeStr,
      impact,
      forecast: item.forecast || "-",
      previous: item.previous || "-",
      description: translated.desc,
    });
  }

  if (items.length === 0) throw new Error("Calendar empty");
  if (!coversToday(items)) throw new Error("Calendar outdated");
  return items;
}

function respond(data: { calendar: EconomicCalendarItem[]; fetchedAt: number }) {
  const body: CalendarApiResponse = {
    status: "live",
    calendar: data.calendar,
    lastUpdated: new Date(data.fetchedAt).toISOString(),
  };
  return NextResponse.json(body);
}

export async function GET() {
  const now = Date.now();
  if (lastGood && coversToday(lastGood.calendar) && now - lastGood.fetchedAt < CACHE_DURATION_MS) return respond(lastGood);

  try {
    lastGood = { calendar: await fetchEconomicCalendar(), fetchedAt: now };
    return respond(lastGood);
  } catch (err) {
    console.error("[StateTrading] Calendario económico no disponible:", err);
    if (lastGood && coversToday(lastGood.calendar) && now - lastGood.fetchedAt < STALE_LIMIT_MS) return respond(lastGood);
    const body: CalendarApiResponse = { status: "unavailable", calendar: [], lastUpdated: null };
    return NextResponse.json(body, { headers: { "Cache-Control": "no-store" } });
  }
}
