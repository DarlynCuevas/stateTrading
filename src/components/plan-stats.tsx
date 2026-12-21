"use client";

import * as React from "react";
import type { AttemptResult, PhaseStats, PlanAttempt, PlanStats, Projection, RangeStat, ShotSizeStat } from "@/lib/plans";
import { BarChart3, Clock, Crosshair, Flag, History, Info } from "lucide-react";

// ─── Formato ────────────────────────────────────────────────────────────────

const usd = (n: number, sign = false) =>
  (sign && n > 0 ? "+" : "") +
  n.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2 });
const dec = (n: number, d = 1) => n.toFixed(d).replace(".", ",");
const rFmt = (n: number, d = 1) => `${n > 0 ? "+" : ""}${dec(n, d)} R`;
const pnlColor = (n: number) =>
  n > 0 ? "text-emerald-500" : n < 0 ? "text-rose-500" : "text-slate-500 dark:text-slate-400";
const rango = (r: RangeStat | null, unidad = "") =>
  r ? `${dec(r.media)}${unidad}` : "—";
const rangoSub = (r: RangeStat | null) => (r && r.min !== r.max ? `${r.min}–${r.max}` : "");

/** Por debajo de esta cantidad de disparos las estadísticas aún bailan mucho. */
const MUESTRA_FIABLE = 30;

// ─── Piezas ─────────────────────────────────────────────────────────────────

export function ResultBadge({ resultado, manual }: { resultado: AttemptResult; manual?: boolean }) {
  const estilos: Record<AttemptResult, string> = {
    pasada: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400",
    quemada: "bg-rose-500/15 text-rose-600 dark:text-rose-400",
    en_curso: "bg-slate-500/15 text-slate-600 dark:text-slate-300",
  };
  const texto: Record<AttemptResult, string> = { pasada: "Pasada", quemada: "Quemada", en_curso: "En curso" };
  return (
    <span
      className={`px-1.5 py-0.5 rounded-md text-[10px] font-bold whitespace-nowrap ${estilos[resultado]}`}
      title={manual ? "Marcado a mano" : "Detectado automáticamente"}
    >
      {texto[resultado]}
      {manual ? " ✎" : ""}
    </span>
  );
}

function Tile({ label, value, sub, color }: { label: string; value: React.ReactNode; sub?: React.ReactNode; color?: string }) {
  return (
    <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200/60 dark:border-slate-800">
      <div className="text-[10px] uppercase tracking-wider font-semibold text-slate-500 dark:text-slate-400">{label}</div>
      <div className={`text-lg font-extrabold font-mono ${color ?? "text-slate-900 dark:text-slate-100"}`}>{value}</div>
      {sub && <div className="text-[10px] text-slate-400 font-mono mt-0.5">{sub}</div>}
    </div>
  );
}

function Section({ icon: Icon, title, children }: { icon: React.ElementType; title: string; children: React.ReactNode }) {
  return (
    <div className="space-y-2">
      <div className="text-[11px] uppercase tracking-wider font-bold text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
        <Icon className="h-3.5 w-3.5 text-indigo-500" /> {title}
      </div>
      {children}
    </div>
  );
}

function SizeTile({ label, s }: { label: string; s: ShotSizeStat }) {
  return (
    <Tile
      label={label}
      value={s.disparos ? `${rFmt(s.esperanzaR, 2)}` : "—"}
      color={s.disparos ? pnlColor(s.esperanzaR) : undefined}
      sub={
        s.disparos
          ? `de media · ${s.disparos} disparo${s.disparos === 1 ? "" : "s"} · acierto ${dec(s.winRate, 0)}% · ${usd(s.totalPnl, true)}`
          : "aún sin datos"
      }
    />
  );
}

function PhaseColumn({ titulo, s }: { titulo: string; s: PhaseStats }) {
  const fila = (k: string, v: React.ReactNode, sub?: string) => (
    <div className="flex items-baseline justify-between gap-2 py-1 border-t border-slate-100 dark:border-slate-800 first:border-t-0">
      <span className="text-slate-500 dark:text-slate-400">{k}</span>
      <span className="font-mono font-semibold text-slate-800 dark:text-slate-100 text-right">
        {v}
        {sub && <span className="text-[10px] text-slate-400 font-normal"> ({sub})</span>}
      </span>
    </div>
  );
  return (
    <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200/60 dark:border-slate-800 text-xs">
      <div className="font-bold text-slate-800 dark:text-slate-100 mb-1">{titulo}</div>
      {fila(
        "Intentos",
        s.intentos,
        `${s.pasadas} pasada${s.pasadas === 1 ? "" : "s"} · ${s.quemadas} quemada${s.quemadas === 1 ? "" : "s"} · ${s.enCurso} en curso`
      )}
      {fila(
        "Tasa de paso",
        s.tasaPaso === null ? "—" : <span className={s.tasaPaso >= 50 ? "text-emerald-500" : "text-amber-500"}>{dec(s.tasaPaso, 0)}%</span>
      )}
      {fila("Disparos para pasar", rango(s.disparos), rangoSub(s.disparos))}
      {fila("Días de sesión", rango(s.diasSesion), rangoSub(s.diasSesion))}
      {fila("Días naturales", rango(s.diasNaturales), rangoSub(s.diasNaturales))}
    </div>
  );
}

function projectionText(p: Projection | null, nombre: string) {
  if (!p) return null;
  return (
    <li>
      <strong>{nombre}</strong> ({dec(p.r)} R): ≈ <strong>{p.disparos} disparos</strong>
      {p.dias > 0 && <> ≈ <strong>{p.dias} días de sesión</strong></>}
    </li>
  );
}

// ─── Panel ──────────────────────────────────────────────────────────────────

export function PlanStatsPanel({ stats: s, attempts }: { stats: PlanStats; attempts: PlanAttempt[] }) {
  const historial = [...attempts].sort((a, b) => b.inicio.localeCompare(a.inicio));
  const rentable = s.esperanzaUsd > 0; // en dólares: 1 R de un medio disparo vale menos que 1 R de uno entero

  return (
    <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 shadow-sm space-y-5">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h4 className="text-sm font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
            <BarChart3 className="h-4 w-4 text-indigo-500" /> Mis estadísticas
          </h4>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            Todas las cuentas de tus planes, incluidas las quemadas y reseteadas · {s.disparos} disparos en {s.diasOperados} días
          </p>
        </div>
        {s.disparos < MUESTRA_FIABLE && (
          <span className="flex items-center gap-1.5 text-[11px] text-amber-700 dark:text-amber-300 bg-amber-500/10 border border-amber-500/20 rounded-lg px-2 py-1">
            <Info className="h-3.5 w-3.5" /> Muestra pequeña: a partir de {MUESTRA_FIABLE} disparos los números son más fiables
          </span>
        )}
      </div>

      <Section icon={BarChart3} title="¿Soy rentable?">
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <Tile
            label="Esperanza por disparo"
            value={rFmt(s.esperanzaR, 2)}
            color={pnlColor(s.esperanzaR)}
            sub={`${usd(s.esperanzaUsd, true)} de media · ${rentable ? "método positivo" : "método no positivo"}`}
          />
          <Tile
            label="Acierto"
            value={`${dec(s.winRate, 0)}%`}
            sub={`${s.ganadas}G / ${s.perdidas}P${s.breakeven ? ` / ${s.breakeven} BE` : ""}`}
          />
          <Tile
            label="Profit factor"
            value={s.profitFactor === null ? "—" : dec(s.profitFactor, 2)}
            color={s.profitFactor === null ? undefined : s.profitFactor >= 1 ? "text-emerald-500" : "text-rose-500"}
            sub={`ganadoras ${rFmt(s.rMedioGanadoras)} · perdedoras ${rFmt(s.rMedioPerdedoras)}`}
          />
          <Tile
            label="Resultado total"
            value={rFmt(s.totalR)}
            color={pnlColor(s.totalR)}
            sub={`${usd(s.totalPnl, true)} · rachas: ${s.rachaGanadora}G máx / ${s.rachaPerdedora}P máx`}
          />
        </div>
      </Section>

      <Section icon={Crosshair} title="¿Me compensa anticiparme?">
        <div className="grid grid-cols-2 gap-3">
          <SizeTile label="Medios disparos (½ bala)" s={s.medios} />
          <SizeTile label="Disparos enteros" s={s.enteros} />
        </div>
        {s.sinStop > 0 && (
          <p className="text-[10px] text-slate-400">
            {s.sinStop} disparo{s.sinStop === 1 ? "" : "s"} sin stop inicial registrado no entra{s.sinStop === 1 ? "" : "n"} en esta comparación.
          </p>
        )}
      </Section>

      <Section icon={Clock} title="¿Cuánto tardo en pasar?">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <PhaseColumn titulo="Fase 1 · Evaluación" s={s.fase1} />
          <PhaseColumn titulo="Fase 2 · Safezone" s={s.fase2} />
        </div>
        <p className="text-[10px] text-slate-400">
          Medias de los intentos pasados (entre paréntesis, mínimo–máximo). Días de sesión = días en que operaste; días
          naturales = del inicio al día en que pasaste.
        </p>
      </Section>

      <Section icon={Flag} title="Proyección a tu ritmo actual">
        {rentable && (s.proyeccion.fase1 || s.proyeccion.fase2) ? (
          <div className="text-xs text-slate-600 dark:text-slate-300 space-y-1">
            <p>
              Con {usd(s.esperanzaUsd, true)} por disparo y {dec(s.disparosPorDia)} disparos por día de sesión, de media necesitas:
            </p>
            <ul className="list-disc pl-5 space-y-0.5">
              {projectionText(s.proyeccion.fase1, "Fase 1, objetivo")}
              {projectionText(s.proyeccion.fase2, "Fase 2, safezone")}
            </ul>
            <p className="text-[10px] text-slate-400">
              Es una media: no tiene en cuenta la consistencia ni las rachas. Afínala con más disparos.
            </p>
          </div>
        ) : (
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {s.disparos === 0
              ? "Aún no hay disparos."
              : "Con la esperanza actual (0 o negativa) el método no llega al objetivo de media: no se puede proyectar."}
          </p>
        )}
      </Section>

      <Section icon={History} title="Historial de cuentas">
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-left text-[10px] uppercase tracking-wider text-slate-400">
                <th className="py-1.5 pr-2">Cuenta</th>
                <th className="py-1.5 pr-2">Fase</th>
                <th className="py-1.5 pr-2">Resultado</th>
                <th className="py-1.5 pr-2">Inicio → fin</th>
                <th className="py-1.5 pr-2 text-right">Disparos</th>
                <th className="py-1.5 pr-2 text-right">Días</th>
                <th className="py-1.5 pr-2 text-right">Acierto</th>
                <th className="py-1.5 pr-2 text-right">R</th>
                <th className="py-1.5 text-right">Neto</th>
              </tr>
            </thead>
            <tbody className="font-mono">
              {historial.map((a) => (
                <tr key={a.key} className="border-t border-slate-100 dark:border-slate-800">
                  <td className="py-1.5 pr-2 font-sans text-slate-800 dark:text-slate-200 whitespace-nowrap">
                    {a.account?.nombre || a.account?.alias || a.assignment.accountId}
                    {a.reset !== null && <span className="text-[10px] text-slate-400"> · reset {a.reset}</span>}
                  </td>
                  <td className="py-1.5 pr-2 text-slate-500">{a.fase}</td>
                  <td className="py-1.5 pr-2 font-sans">
                    <ResultBadge resultado={a.resultado} manual={a.manual} />
                  </td>
                  <td className="py-1.5 pr-2 text-slate-500 whitespace-nowrap">
                    {a.inicio} → {a.fin ?? "hoy"}
                  </td>
                  <td className="py-1.5 pr-2 text-right text-slate-700 dark:text-slate-200">{a.disparos}</td>
                  <td className="py-1.5 pr-2 text-right text-slate-500 whitespace-nowrap" title="días de sesión / días naturales">
                    {a.diasSesion} / {a.diasNaturales}
                  </td>
                  <td className="py-1.5 pr-2 text-right text-slate-500">{a.disparos ? `${dec(a.winRate, 0)}%` : "—"}</td>
                  <td className={`py-1.5 pr-2 text-right font-semibold ${pnlColor(a.totalR)}`}>{rFmt(a.totalR)}</td>
                  <td className={`py-1.5 text-right ${pnlColor(a.totalPnl)}`}>{usd(a.totalPnl, true)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="text-[10px] text-slate-400">
          Los disparos y días cuentan hasta pasar o quemar la cuenta. En fase 2 la fondeada sigue operando tras crear la safezone,
          pero el intento se cierra ese día.
        </p>
      </Section>
    </div>
  );
}
