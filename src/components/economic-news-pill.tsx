"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import {
  EconomicEvent,
  getTodayNewsStatus,
  NEWS_RISK_WINDOW_MIN,
} from "@/lib/economic-calendar";
import { CalendarApiResponse } from "@/lib/news-types";
import {
  Flame,
  AlertTriangle,
  Clock,
  Calendar,
  X,
  ShieldAlert,
  Info,
  ChevronRight,
} from "lucide-react";

export function EconomicNewsPill({ onOpenFullNews }: { onOpenFullNews?: () => void } = {}) {
  const [mounted, setMounted] = React.useState(false);
  const [modalOpen, setModalOpen] = React.useState(false);
  const [status, setStatus] = React.useState(() => getTodayNewsStatus([]));
  const [allWeeklyEvents, setAllWeeklyEvents] = React.useState<EconomicEvent[]>([]);
  const [availability, setAvailability] = React.useState<"loading" | "live" | "unavailable">("loading");

  React.useEffect(() => {
    setMounted(true);
  }, []);

  // Noticias rojas de EE. UU. desde /api/news, cada 60 s.
  // Si no hay datos reales se avisa; nunca se rellena con eventos de ejemplo.
  React.useEffect(() => {
    let isMounted = true;

    async function syncEvents() {
      try {
        const res = await fetch("/api/news");
        if (!res.ok) throw new Error("Error fetching /api/news");
        const json: CalendarApiResponse = await res.json();
        if (json.status !== "live") throw new Error("Calendario no disponible");
        const events: EconomicEvent[] = json.calendar
          .filter((c) => c.impact === "HIGH" && c.country === "USD")
          .map((c) => ({
            id: c.id,
            title: c.title,
            currency: c.country,
            impact: "HIGH" as const,
            dateTime: `${c.date}T${c.time}:00`,
            timeFormatted: c.time,
            forecast: c.forecast,
            previous: c.previous,
            description: c.description || "",
          }));
        if (!isMounted) return;
        setAllWeeklyEvents(events);
        setStatus(getTodayNewsStatus(events));
        setAvailability("live");
      } catch {
        if (!isMounted) return;
        setAllWeeklyEvents([]);
        setStatus(getTodayNewsStatus([]));
        setAvailability("unavailable");
      }
    }

    syncEvents();
    const interval = setInterval(syncEvents, 60000);
    return () => {
      isMounted = false;
      clearInterval(interval);
    };
  }, []);

  // Cerrar modal al presionar Escape
  React.useEffect(() => {
    if (!modalOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setModalOpen(false);
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [modalOpen]);

  const { todayEvents, nextEvent, minutesToNext, isImminent, isInHighRiskWindow } = status;

  return (
    <>
      {/* Píldora compacta en el Navbar */}
      <button
        type="button"
        onClick={() => setModalOpen(true)}
        className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer select-none ${
          availability === "unavailable"
            ? "bg-amber-500/15 text-amber-700 dark:text-amber-400 border border-amber-500/40"
            : isInHighRiskWindow
            ? "bg-rose-500 text-white animate-pulse shadow-md shadow-rose-500/30"
            : isImminent
            ? "bg-rose-500/15 text-rose-600 dark:text-rose-400 border border-rose-500/40 hover:bg-rose-500/25 animate-pulse"
            : todayEvents.length > 0
            ? "bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/30 hover:bg-rose-500/20"
            : "bg-slate-100 dark:bg-slate-800/60 text-slate-500 dark:text-slate-400 hover:bg-slate-200 dark:hover:bg-slate-700/60"
        }`}
        title="Calendario Económico de Noticias de Alto Impacto (Carpetas Rojas)"
      >
        {availability === "loading" ? (
          <span>Cargando noticias…</span>
        ) : availability === "unavailable" ? (
          <>
            <AlertTriangle className="h-3.5 w-3.5" />
            <span>Calendario no disponible</span>
          </>
        ) : isInHighRiskWindow ? (
          <>
            <Flame className="h-3.5 w-3.5" />
            <span>
              {nextEvent?.title.split(" ")[0]} • ¡RIESGO EXTREMO!
            </span>
          </>
        ) : isImminent && minutesToNext !== null ? (
          <>
            <span className="h-2 w-2 rounded-full bg-rose-500 animate-ping shrink-0" />
            <span className="font-mono">
              🔴 {nextEvent?.title.split(" ")[0]} en {minutesToNext}m
            </span>
          </>
        ) : todayEvents.length > 0 ? (
          <>
            <span className="h-2 w-2 rounded-full bg-rose-500 shrink-0" />
            <span>
              {todayEvents.length} {todayEvents.length === 1 ? "noticia roja" : "noticias rojas"} hoy
            </span>
          </>
        ) : (
          <>
            <span className="h-2 w-2 rounded-full bg-emerald-500 shrink-0" />
            <span>Sin noticias rojas</span>
          </>
        )}
      </button>

      {/* Modal / Panel del Calendario Económico (Teleportado directamente a document.body) */}
      {modalOpen && mounted && typeof document !== "undefined" && createPortal(
        <div
          className="fixed inset-0 z-[9999] flex items-center justify-center p-4 sm:p-6 bg-slate-950/75 backdrop-blur-md animate-fadeIn overflow-y-auto"
          onClick={() => setModalOpen(false)}
        >
          <div
            className="relative w-full max-w-xl my-auto flex flex-col rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden max-h-[85vh]"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="shrink-0 p-5 border-b border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/70 flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="h-10 w-10 rounded-xl bg-rose-500/10 text-rose-500 flex items-center justify-center">
                  <ShieldAlert className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                    <span>Noticias de Alto Impacto (Filtro Anti-Slippage)</span>
                    <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-rose-500/10 text-rose-600 font-bold">
                      USD
                    </span>
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Sin entradas ni órdenes {NEWS_RISK_WINDOW_MIN} minutos antes y después de estas noticias
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="p-2 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {/* Contenido */}
            <div className="p-5 space-y-5 overflow-y-auto flex-1 min-h-0 text-xs">
              {availability === "unavailable" && (
                <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/20 flex items-start gap-3 text-amber-800 dark:text-amber-300 leading-relaxed">
                  <Info className="h-4 w-4 text-amber-500 shrink-0 mt-0.5" />
                  <span>
                    <strong>No se han podido cargar las noticias.</strong> Puede haber noticias importantes hoy:
                    compruébalas en otro calendario antes de operar.
                  </span>
                </div>
              )}

              {/* Eventos de Hoy */}
              <div>
                <h4 className="font-bold text-slate-800 dark:text-slate-200 mb-2.5 flex items-center gap-1.5 text-xs uppercase tracking-wider text-slate-500">
                  <Clock className="h-3.5 w-3.5 text-rose-500" />
                  <span>Noticias de Hoy ({new Date().toLocaleDateString("es-ES", { weekday: "long", day: "numeric", month: "short" })})</span>
                </h4>

                {todayEvents.length === 0 ? (
                  <div className="p-4 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/30 text-center text-slate-400">
                    {availability === "live" ? "No hay noticias rojas de EE. UU. hoy." : "Sin datos."}
                  </div>
                ) : (
                  <div className="space-y-2">
                    {todayEvents.map((ev) => (
                      <div
                        key={ev.id}
                        className="p-3.5 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-800/40 flex items-start justify-between gap-3 hover:border-slate-300 transition-colors"
                      >
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="font-mono font-bold text-xs px-2 py-0.5 rounded bg-rose-500/10 text-rose-600 dark:text-rose-400">
                              {ev.timeFormatted} Madrid
                            </span>
                            <span className="font-bold text-slate-900 dark:text-slate-100">
                              {ev.title}
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 leading-relaxed">
                            {ev.description}
                          </p>
                        </div>
                        {ev.forecast && (
                          <div className="text-right shrink-0">
                            <span className="text-[10px] text-slate-400 block font-semibold uppercase">
                              Prev: {ev.previous || "--"}
                            </span>
                            <span className="text-xs font-mono font-bold text-slate-700 dark:text-slate-300">
                              Previsión: {ev.forecast}
                            </span>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Eventos de Toda la Semana */}
              <div>
                <h4 className="font-bold text-slate-800 dark:text-slate-200 mb-2.5 flex items-center gap-1.5 text-xs uppercase tracking-wider text-slate-500">
                  <Calendar className="h-3.5 w-3.5 text-blue-500" />
                  <span>Noticias Rojas de la Semana</span>
                </h4>
                <div className="space-y-2">
                  {allWeeklyEvents.map((ev) => {
                    const eventDate = new Date(ev.dateTime);
                    const dayLabel = eventDate.toLocaleDateString("es-ES", {
                      weekday: "short",
                      day: "numeric",
                    });
                    return (
                      <div
                        key={ev.id}
                        className="p-2.5 rounded-lg border border-slate-100 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-900 flex items-center justify-between text-xs"
                      >
                        <div className="flex items-center gap-2.5">
                          <span className="font-mono text-slate-400 w-16 capitalize">
                            {dayLabel}
                          </span>
                          <span className="font-mono font-bold text-slate-700 dark:text-slate-300">
                            {ev.timeFormatted}
                          </span>
                          <span className="font-medium text-slate-800 dark:text-slate-200">
                            {ev.title}
                          </span>
                        </div>
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-rose-500/10 text-rose-500 uppercase">
                          Alto Impacto
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Footer */}
            <div className="shrink-0 p-4 border-t border-slate-100 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/80 flex items-center justify-between gap-2 flex-wrap">
              <span className="text-[11px] text-slate-400">
                Horarios ajustados a Europa/Madrid
              </span>
              <div className="flex items-center gap-2">
                {onOpenFullNews && (
                  <button
                    type="button"
                    onClick={() => {
                      setModalOpen(false);
                      onOpenFullNews();
                    }}
                    className="px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white transition-colors flex items-center gap-1.5 shadow-sm"
                  >
                    <span>Ver Calendario Completo</span>
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 transition-colors"
                >
                  Cerrar
                </button>
              </div>
            </div>
          </div>
        </div>,
        document.body
      )}
    </>
  );
}
