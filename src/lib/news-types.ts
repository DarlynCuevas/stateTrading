export type ImpactLevel = "HIGH" | "MEDIUM" | "LOW" | "HOLIDAY";

export interface EconomicCalendarItem {
  id: string;
  title: string;
  country: string; // "USD", "EUR", "GBP", etc.
  date: string; // ISO string o "2026-11-17"
  time: string; // "14:30"
  impact: ImpactLevel;
  forecast?: string;
  previous?: string;
  actual?: string;
  description?: string;
  isPast?: boolean;
}

export interface CalendarApiResponse {
  /** "unavailable": la fuente falla y no hay datos reales recientes. No significa "sin noticias". */
  status: "live" | "unavailable";
  calendar: EconomicCalendarItem[];
  lastUpdated: string | null;
}
