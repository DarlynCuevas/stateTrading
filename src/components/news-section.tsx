"use client";

import * as React from "react";
import { EconomicCalendarItem, CalendarApiResponse } from "@/lib/news-types";
import { NEWS_RISK_WINDOW_MIN } from "@/lib/economic-calendar";
import { CalendarDays, RefreshCw, AlertTriangle, FolderOpen, Filter } from "lucide-react";

function formatDateHeader(dateStr: string): string {
  try {
    const parts = dateStr.split("-");
    if (parts.length === 3) {
      const year = parseInt(parts[0], 10);
      const month = parseInt(parts[1], 10) - 1;
      const day = parseInt(parts[2], 10);
      const eventDate = new Date(year, month, day);

      const now = new Date();
      const isToday =
        now.getFullYear() === year && now.getMonth() === month && now.getDate() === day;

      const tomorrow = new Date(now);
      tomorrow.setDate(now.getDate() + 1);
      const isTomorrow =
        tomorrow.getFullYear() === year &&
        tomorrow.getMonth() === month &&
        tomorrow.getDate() === day;

      const formatted = eventDate.toLocaleDateString("es-ES", {
        weekday: "long",
        day: "numeric",
        month: "long",
      });
      const capitalized = formatted.charAt(0).toUpperCase() + formatted.slice(1);

      if (isToday) return `Hoy — ${capitalized}`;
      if (isTomorrow) return `Mañana — ${capitalized}`;
      return capitalized;
    }
    return dateStr;
  } catch {
    return dateStr;
  }
}

export function NewsSection() {
  const [data, setData] = React.useState<CalendarApiResponse | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [refreshing, setRefreshing] = React.useState(false);

  // Filtros del Calendario
  const [impactFilter, setImpactFilter] = React.useState<string>("HIGH");
  const [currencyFilter, setCurrencyFilter] = React.useState<string>("USD");

  const fetchNewsData = React.useCallback(async (isManualRefresh = false) => {
    if (isManualRefresh) setRefreshing(true);
    else setLoading(true);

    try {
      const res = await fetch("/api/news");
      if (!res.ok) throw new Error("Error al obtener noticias");
      const json: CalendarApiResponse = await res.json();
      setData(json);
    } catch (err) {
      console.error("Error al cargar el calendario:", err);
      setData({ status: "unavailable", calendar: [], lastUpdated: null });
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  React.useEffect(() => {
    fetchNewsData();
    // Auto refrescar cada 5 minutos
    const interval = setInterval(() => {
      fetchNewsData(true);
    }, 5 * 60 * 1000);
    return () => clearInterval(interval);
  }, [fetchNewsData]);

  // Filtrado de calendario
  const filteredCalendar = React.useMemo(() => {
    if (!data?.calendar) return [];
    return data.calendar.filter((item) => {
      const matchesImpact =
        impactFilter === "ALL" ||
        item.impact === impactFilter;

      const matchesCurrency =
        currencyFilter === "ALL" ||
        item.country.toUpperCase() === currencyFilter.toUpperCase();

      return matchesImpact && matchesCurrency;
    });
  }, [data?.calendar, impactFilter, currencyFilter]);

  // Agrupación de eventos del calendario por fecha
  const groupedCalendar = React.useMemo(() => {
    const groups: Record<string, EconomicCalendarItem[]> = {};
    for (const item of filteredCalendar) {
      const d = item.date || "Semana actual";
      if (!groups[d]) groups[d] = [];
      groups[d].push(item);
    }
    return groups;
  }, [filteredCalendar]);

  return (
    <div className="space-y-6 animate-fadeIn">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
            <CalendarDays className="h-5 w-5 text-rose-500" />
            <span>Calendario Económico</span>
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Hora de Madrid. Sin entradas ni órdenes {NEWS_RISK_WINDOW_MIN} minutos antes y después de las noticias rojas de EE. UU.
          </p>
        </div>
        <button
          type="button"
          onClick={() => fetchNewsData(true)}
          disabled={refreshing}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors disabled:opacity-60 shrink-0"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
          <span>{refreshing ? "Actualizando..." : "Refrescar"}</span>
        </button>
      </div>

        <div className="space-y-5">
          {/* Filtros del Calendario */}
          <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-xs font-semibold text-slate-500 mr-1 flex items-center gap-1">
                <Filter className="h-3.5 w-3.5" /> Impacto:
              </span>
              {[
                { id: "ALL", label: "Todas las carpetas" },
                { id: "HIGH", label: "🔴 Rojas (Alto)", color: "text-rose-600 font-bold" },
                { id: "MEDIUM", label: "🟠 Naranjas (Medio)", color: "text-amber-600 font-bold" },
                { id: "LOW", label: "🟡 Amarillas (Bajo)", color: "text-yellow-600 font-bold" },
              ].map((f) => (
                <button
                  key={f.id}
                  onClick={() => setImpactFilter(f.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs transition-colors ${
                    impactFilter === f.id
                      ? "bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900 font-bold"
                      : "bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 hover:bg-slate-200"
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>

            {/* Divisa */}
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-semibold text-slate-500 mr-1">Divisa:</span>
              {["ALL", "USD", "EUR", "GBP"].map((curr) => (
                <button
                  key={curr}
                  onClick={() => setCurrencyFilter(curr)}
                  className={`px-2.5 py-1 rounded-md text-xs font-mono font-bold transition-colors ${
                    currencyFilter === curr
                      ? "bg-blue-600 text-white"
                      : "bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 hover:bg-slate-200"
                  }`}
                >
                  {curr}
                </button>
              ))}
            </div>
          </div>

          {/* Listado agrupado por días */}
          {loading ? (
            <div className="p-12 text-center rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
              <RefreshCw className="h-6 w-6 animate-spin text-rose-500 mx-auto mb-2" />
              <p className="text-xs text-slate-500">Cargando eventos del calendario económico...</p>
            </div>
          ) : data?.status !== "live" ? (
            <div className="p-12 text-center rounded-2xl bg-amber-500/10 border border-amber-500/30">
              <AlertTriangle className="h-8 w-8 text-amber-500 mx-auto mb-2" />
              <p className="text-sm font-semibold text-amber-800 dark:text-amber-300">Calendario no disponible</p>
              <p className="text-xs text-amber-700 dark:text-amber-400 mt-1">
                Puede haber noticias importantes hoy: compruébalas en otro calendario antes de operar.
              </p>
            </div>
          ) : Object.keys(groupedCalendar).length === 0 ? (
            <div className="p-12 text-center rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
              <FolderOpen className="h-8 w-8 text-slate-400 mx-auto mb-2 opacity-50" />
              <p className="text-sm font-semibold text-slate-700 dark:text-slate-300">
                No hay eventos para los filtros seleccionados
              </p>
              <button
                onClick={() => {
                  setImpactFilter("ALL");
                  setCurrencyFilter("ALL");
                }}
                className="mt-3 px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300"
              >
                Ver todos los eventos
              </button>
            </div>
          ) : (
            <div className="space-y-4">
              {Object.entries(groupedCalendar).map(([dateStr, events]) => (
                <div
                  key={dateStr}
                  className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden shadow-sm"
                >
                  {/* Cabecera del Día */}
                  <div className="px-5 py-3 bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <CalendarDays className="h-4 w-4 text-slate-500" />
                      <span className="text-xs font-bold text-slate-800 dark:text-slate-200">
                        {formatDateHeader(dateStr)}
                      </span>
                    </div>
                    <span className="text-[11px] font-medium text-slate-500">
                      {events.length} {events.length === 1 ? "evento" : "eventos"}
                    </span>
                  </div>

                  {/* Tabla / Tarjetas de Eventos */}
                  <div className="divide-y divide-slate-100 dark:divide-slate-800">
                    {events.map((event) => (
                      <div
                        key={event.id}
                        className="p-4 flex flex-col md:flex-row md:items-center justify-between gap-3 hover:bg-slate-50/50 dark:hover:bg-slate-800/30 transition-colors"
                      >
                        <div className="flex items-start gap-3">
                          {/* Carpeta según impacto */}
                          <div
                            className={`p-2 rounded-xl shrink-0 mt-0.5 ${
                              event.impact === "HIGH"
                                ? "bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/20"
                                : event.impact === "MEDIUM"
                                ? "bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/20"
                                : "bg-yellow-500/10 text-yellow-600 dark:text-yellow-400 border border-yellow-500/20"
                            }`}
                            title={`Carpeta de impacto ${event.impact}`}
                          >
                            <FolderOpen className="h-5 w-5" />
                          </div>

                          <div>
                            <div className="flex items-center gap-2">
                              <span className="px-1.5 py-0.5 rounded text-[10px] font-mono font-bold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                                {event.country}
                              </span>
                              <span className="font-mono text-xs font-bold text-slate-900 dark:text-slate-100">
                                {event.time}
                              </span>
                              <span
                                className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${
                                  event.impact === "HIGH"
                                    ? "bg-rose-500/10 text-rose-600"
                                    : event.impact === "MEDIUM"
                                    ? "bg-amber-500/10 text-amber-600"
                                    : "bg-yellow-500/10 text-yellow-600"
                                }`}
                              >
                                {event.impact === "HIGH"
                                  ? "ALTO IMPACTO"
                                  : event.impact === "MEDIUM"
                                  ? "MEDIO"
                                  : "BAJO"}
                              </span>
                            </div>

                            <h4 className="text-xs font-bold text-slate-900 dark:text-slate-100 mt-1">
                              {event.title}
                            </h4>

                            {event.description && (
                              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                                {event.description}
                              </p>
                            )}
                          </div>
                        </div>

                        {/* Previsiones y Resultados */}
                        <div className="flex items-center gap-4 text-xs font-mono self-end md:self-auto shrink-0 bg-slate-50 dark:bg-slate-800/50 px-3 py-1.5 rounded-lg border border-slate-100 dark:border-slate-800">
                          <div>
                            <span className="text-[10px] text-slate-400 block font-sans">Previsión</span>
                            <span className="font-semibold text-slate-700 dark:text-slate-300">
                              {event.forecast || "-"}
                            </span>
                          </div>
                          <div className="w-px h-6 bg-slate-200 dark:bg-slate-700" />
                          <div>
                            <span className="text-[10px] text-slate-400 block font-sans">Previo</span>
                            <span className="font-semibold text-slate-700 dark:text-slate-300">
                              {event.previous || "-"}
                            </span>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
    </div>
  );
}
