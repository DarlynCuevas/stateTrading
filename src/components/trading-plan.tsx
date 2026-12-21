"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { Account, Operation } from "@/lib/operations";
import {
  TradingPlan,
  PlanProgress,
  PLAN_PRESET,
  savePlan,
  deletePlan,
  assignmentPhase,
  findPhase2Offers,
  Phase2Offer,
  PlanAttempt,
  AttemptResult,
  listAttempts,
  computePlanStats,
} from "@/lib/plans";
import { PlanStatsPanel, ResultBadge } from "@/components/plan-stats";
import { currentTradingDayKey } from "@/lib/trading-day";
import {
  Target,
  Crosshair,
  Plus,
  Edit3,
  Trash2,
  X,
  AlertTriangle,
  CheckCircle2,
  Scale,
  ListChecks,
  Database,
  ShieldCheck,
  ArrowRight,
} from "lucide-react";

// ─── Formato ────────────────────────────────────────────────────────────────

const usd = (n: number, sign = false) =>
  (sign && n > 0 ? "+" : "") +
  n.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2 });
const rFmt = (n: number) => `${n > 0 ? "+" : ""}${n.toFixed(1).replace(".", ",")} R`;
/** 6.5 → "6,5"; 6 → "6" */
const balasFmt = (n: number) => String(n).replace(".", ",");
const pnlColor = (n: number) =>
  n > 0 ? "text-emerald-500" : n < 0 ? "text-rose-500" : "text-slate-500 dark:text-slate-400";

// ─── Tarjeta de progreso de una cuenta ──────────────────────────────────────

function PlanProgressCard({
  plan,
  account,
  progress,
  attempt,
  compact,
}: {
  plan: TradingPlan;
  account: Account | undefined;
  progress: PlanProgress;
  attempt?: PlanAttempt;
  compact?: boolean;
}) {
  const p = progress;
  // Bloque que se ve en la barra: el que está en curso, o el último cerrado si aún no ha empezado el siguiente
  const bloqueVisible = p.enBloque === 0 && p.total > 0 ? p.bloqueActual - 1 : p.bloqueActual;
  const opsBloque = p.operaciones.filter((o) => o.bloque === bloqueVisible);
  const balasBloque = opsBloque.reduce((s, o) => s + o.balas, 0);
  // Cada disparo ocupa lo que gasta (un medio, media casilla); el resto son balas por gastar
  const segmentos: { op?: (typeof opsBloque)[number]; balas: number }[] = opsBloque.map((op) => ({ op, balas: op.balas }));
  for (let libre = p.muestra - balasBloque; libre > 1e-9; ) {
    const b = libre % 1 || 1;
    segmentos.push({ balas: b });
    libre -= b;
  }

  return (
    <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 shadow-sm space-y-4">
      {/* Cabecera */}
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-3">
          <div className="h-10 w-10 rounded-xl bg-indigo-500/10 text-indigo-500 flex items-center justify-center shrink-0">
            <Crosshair className="h-5 w-5" />
          </div>
          <div>
            <div className="text-sm font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2 flex-wrap">
              {plan.nombre} · {account?.nombre || account?.alias || "Cuenta"}
              <span
                className={`px-1.5 py-0.5 rounded-md text-[10px] font-bold ${
                  p.fase === 2
                    ? "bg-sky-500/15 text-sky-600 dark:text-sky-400"
                    : "bg-indigo-500/15 text-indigo-600 dark:text-indigo-400"
                }`}
              >
                {p.fase === 2 ? "Fase 2 · Safezone" : "Fase 1 · Evaluación"}
              </span>
              {attempt && attempt.resultado !== "en_curso" && <ResultBadge resultado={attempt.resultado} manual={attempt.manual} />}
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              1 R = {usd(plan.riesgoPorOperacion)} (margen +{usd(plan.toleranciaUsd)}) · bloques de {plan.muestraOperaciones} balas
              {plan.setup ? ` · ${plan.setup}` : ""}
            </div>
          </div>
        </div>
        <div className="text-right">
          <div className="text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400 font-semibold">
            Disparos
          </div>
          <div className="text-xl font-extrabold font-mono text-slate-900 dark:text-slate-100">
            {p.total}
          </div>
          <div className="text-[10px] text-slate-400 font-mono">
            bloque {bloqueVisible} · {balasFmt(balasBloque)} de {p.muestra} balas
          </div>
        </div>
      </div>

      {/* Barra del bloque visible: un segmento por disparo */}
      <div className="flex gap-1">
        {segmentos.map(({ op, balas }, i) => (
          <div
            key={i}
            style={{ flexGrow: balas, flexBasis: 0 }}
            title={
              op
                ? `${op.balas === 0.5 ? "Medio disparo" : "Disparo"} #${op.numero} ${op.dia} ${op.symbol} · ${usd(op.netPnl, true)} · ${rFmt(op.r)}${op.fueraDePlan ? " · FUERA DE PLAN" : ""}`
                : "Bala por gastar"
            }
            className={`h-2.5 rounded-full ${
              !op
                ? "bg-slate-200 dark:bg-slate-800"
                : op.netPnl > 0
                  ? "bg-emerald-500"
                  : op.netPnl < 0
                    ? "bg-rose-500"
                    : "bg-slate-400"
            } ${op?.fueraDePlan ? "ring-2 ring-amber-400 ring-offset-1 ring-offset-white dark:ring-offset-slate-900" : ""}`}
          />
        ))}
      </div>

      {/* Contadores */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <Stat label={`Bloque ${bloqueVisible}`}>
          <span className="text-slate-900 dark:text-slate-100">
            {balasFmt(balasBloque)}
            <span className="text-sm text-slate-400 font-medium"> de {p.muestra} balas</span>
          </span>
          <Sub>
            {p.total} disparo{p.total === 1 ? "" : "s"} en total
            {attempt ? ` · ${attempt.diasSesion} día${attempt.diasSesion === 1 ? "" : "s"} de sesión` : ""}
          </Sub>
        </Stat>

        <Stat label="Resultado del plan">
          <span className={pnlColor(p.totalR)}>{rFmt(p.totalR)}</span>
          <Sub>{usd(p.totalPnl, true)} · {p.ganadas}G / {p.perdidas}P</Sub>
        </Stat>

        <Stat label="Margen hasta liquidación">
          <span className={p.balas <= 2 ? "text-rose-500" : p.balas <= 4 ? "text-amber-500" : "text-slate-900 dark:text-slate-100"}>
            {p.balas} R
          </span>
          <Sub>colchón {usd(p.colchon)} · pérdidas de 1 R que aguantas</Sub>
        </Stat>

        {p.safezone ? (
          <Stat label="Safezone">
            <span className={p.safezone.creada ? "text-emerald-500" : "text-slate-900 dark:text-slate-100"}>
              {p.safezone.pct.toFixed(0)}%
            </span>
            <Sub>
              {p.safezone.creada
                ? `¡Creada! Liquidación fija en ${usd(p.safezone.bloqueo)}`
                : `faltan ${usd(p.safezone.restanteUsd)} ≈ ${p.safezone.restanteR.toFixed(1).replace(".", ",")} R`}
            </Sub>
          </Stat>
        ) : p.objetivo ? (
          <Stat label="Objetivo de la prueba">
            <span className={p.objetivo.alcanzado ? "text-emerald-500" : "text-slate-900 dark:text-slate-100"}>
              {p.objetivo.pct.toFixed(0)}%
            </span>
            <Sub>
              {p.objetivo.alcanzado
                ? `¡Alcanzado! (${usd(p.objetivo.usd)})`
                : `faltan ${usd(p.objetivo.restanteUsd)} ≈ ${p.objetivo.restanteR.toFixed(1).replace(".", ",")} R`}
              {p.objetivo.subidoPorConsistencia && ` · subido de ${usd(p.objetivo.base)} por la consistencia`}
            </Sub>
          </Stat>
        ) : (
          <Stat label="R medio">
            <span className={pnlColor(p.rMedio)}>{rFmt(p.rMedio)}</span>
            <Sub>por operación</Sub>
          </Stat>
        )}

        <Stat label="Fuera de plan">
          <span className={p.fueraDePlan > 0 ? "text-amber-500" : "text-emerald-500"}>{p.fueraDePlan}</span>
          <Sub>
            riesgo &gt; {usd(p.limiteStop)} o pérdida mayor que el stop inicial
            {p.perdidaMedia > 0 ? ` · pérdida media ${usd(p.perdidaMedia)}` : ""}
            {p.diasConExceso > 0 ? ` · ${p.diasConExceso} días > ${plan.maxOpsDia} ops` : ""}
          </Sub>
        </Stat>
      </div>

      {/* Barra del objetivo */}
      {p.objetivo && (
        <div className="space-y-1">
          <div className="h-1.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
            <div
              className={`h-full rounded-full ${p.objetivo.alcanzado ? "bg-emerald-500" : "bg-indigo-500"}`}
              style={{ width: `${p.objetivo.pct}%` }}
            />
          </div>
          <div className="flex justify-between text-[10px] text-slate-400 font-mono">
            <span>Beneficio de la cuenta {usd(p.objetivo.beneficioCuenta, true)}</span>
            <span>
              Objetivo {usd(p.objetivo.usd)} ({p.objetivo.r.toFixed(1).replace(".", ",")} R)
              {p.objetivo.subidoPorConsistencia && ` · base ${usd(p.objetivo.base)}`}
            </span>
          </div>
        </div>
      )}

      {/* Barra de la safezone (fase 2) */}
      {p.safezone && account && (
        <div className="space-y-1">
          <div className="h-1.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
            <div
              className={`h-full rounded-full ${p.safezone.creada ? "bg-emerald-500" : "bg-sky-500"}`}
              style={{ width: `${p.safezone.pct}%` }}
            />
          </div>
          <div className="flex justify-between text-[10px] text-slate-400 font-mono">
            <span>Saldo {usd(account.balance)}</span>
            <span>Safezone {usd(p.safezone.nivel)} al cierre de sesión</span>
          </div>
        </div>
      )}

      {p.safezone?.creada && (
        <div className="flex items-start gap-2 p-2.5 rounded-lg text-xs border bg-emerald-500/10 border-emerald-500/20 text-emerald-800 dark:text-emerald-300">
          <ShieldCheck className="h-4 w-4 shrink-0 mt-0.5" />
          <span>
            <strong>Safezone creada.</strong> El drawdown ya no sube: la liquidación queda en {usd(p.safezone.bloqueo)}.
          </span>
        </div>
      )}

      {/* Fase 1 superada */}
      {p.faseSuperada && (
        <div className="flex items-start gap-2 p-2.5 rounded-lg text-xs border bg-emerald-500/10 border-emerald-500/20 text-emerald-800 dark:text-emerald-300">
          <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
          <span>
            <strong>Fase 1 superada:</strong> objetivo alcanzado{p.consistencia ? " y consistencia dentro del límite" : ""}. Cuando
            sincronices la cuenta fondeada, la app te propondrá continuar el plan en fase 2 (safezone).
          </span>
        </div>
      )}

      {/* Consistencia */}
      {p.consistencia && p.consistencia.mejorDia > 0 && (
        <div
          className={`flex items-start gap-2 p-2.5 rounded-lg text-xs border ${
            p.consistencia.ok
              ? "bg-emerald-500/10 border-emerald-500/20 text-emerald-800 dark:text-emerald-300"
              : "bg-amber-500/10 border-amber-500/20 text-amber-800 dark:text-amber-300"
          }`}
        >
          <Scale className="h-4 w-4 shrink-0 mt-0.5" />
          <span>
            <strong>Consistencia {p.consistencia.pct.toFixed(0)}%</strong> (máx. {p.consistencia.max}%): mejor día{" "}
            {usd(p.consistencia.mejorDia)}.{" "}
            {p.consistencia.ok
              ? "Dentro del límite."
              : `Con este mejor día Lucid sube el objetivo a ${usd(p.consistencia.beneficioNecesario)}.`}
            {p.consistencia.maxDiaSinSubir > 0 &&
              !p.objetivo?.alcanzado &&
              ` Máximo por día sin que vuelva a subir: ${usd(p.consistencia.maxDiaSinSubir)}.`}
          </span>
        </div>
      )}

      {/* Resumen por bloques: la cuenta sigue contando después del primero */}
      {p.muestraCompleta && !compact && (
        <div className="space-y-1.5">
          <div className="text-[10px] uppercase tracking-wider font-semibold text-slate-500 dark:text-slate-400">
            Bloques de {p.muestra} balas
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs font-mono">
              <tbody>
                {p.bloques.map((b) => (
                  <tr key={b.numero} className="border-t border-slate-100 dark:border-slate-800">
                    <td className="py-1.5 pr-2 font-sans font-semibold text-slate-700 dark:text-slate-200 whitespace-nowrap">
                      {b.completo ? (
                        b.totalR > 0 ? (
                          <CheckCircle2 className="inline h-3.5 w-3.5 mr-1 text-emerald-500" />
                        ) : (
                          <AlertTriangle className="inline h-3.5 w-3.5 mr-1 text-rose-500" />
                        )
                      ) : null}
                      Bloque {b.numero}
                    </td>
                    <td className="py-1.5 pr-2 text-slate-400 whitespace-nowrap">
                      disparos {b.desdeOp}–{b.hastaOp} · {balasFmt(b.balas)} balas
                      {!b.completo && " (en curso)"}
                    </td>
                    <td className="py-1.5 pr-2 text-slate-500 whitespace-nowrap">
                      {b.ganadas}G / {b.perdidas}P · {b.winRate.toFixed(0)}%
                    </td>
                    <td className={`py-1.5 pr-2 text-right font-semibold ${pnlColor(b.totalR)}`}>{rFmt(b.totalR)}</td>
                    <td className={`py-1.5 text-right ${pnlColor(b.totalPnl)}`}>{usd(b.totalPnl, true)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Lista de operaciones del plan */}
      {!compact && p.operaciones.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-left text-[10px] uppercase tracking-wider text-slate-400">
                <th className="py-1.5 pr-2">#</th>
                <th className="py-1.5 pr-2">Día</th>
                <th className="py-1.5 pr-2">Símbolo</th>
                <th className="py-1.5 pr-2">Lado</th>
                <th className="py-1.5 pr-2 text-right">Bala</th>
                <th className="py-1.5 pr-2 text-right">Riesgo</th>
                <th className="py-1.5 pr-2 text-right">Neto</th>
                <th className="py-1.5 pr-2 text-right">R</th>
                <th className="py-1.5"></th>
              </tr>
            </thead>
            <tbody className="font-mono">
              {[...p.operaciones].reverse().map((op) => (
                <tr key={op.id} className="border-t border-slate-100 dark:border-slate-800">
                  <td className="py-1.5 pr-2 text-slate-500">
                    {op.numero}
                    {p.muestraCompleta && <span className="text-[9px] text-slate-400"> B{op.bloque}</span>}
                  </td>
                  <td className="py-1.5 pr-2 text-slate-600 dark:text-slate-300">{op.dia}</td>
                  <td className="py-1.5 pr-2 text-slate-800 dark:text-slate-200">{op.symbol}</td>
                  <td className="py-1.5 pr-2 text-slate-600 dark:text-slate-300">{op.type}</td>
                  <td className="py-1.5 pr-2 text-right text-slate-600 dark:text-slate-300">{op.balas === 0.5 ? "½" : balasFmt(op.balas)}</td>
                  <td
                    className="py-1.5 pr-2 text-right text-slate-500"
                    title={op.riesgoUsd === null ? "Stop inicial no registrado: cuenta como disparo entero" : "Según el stop inicial"}
                  >
                    {op.riesgoUsd === null ? "—" : usd(op.riesgoUsd)}
                  </td>
                  <td className={`py-1.5 pr-2 text-right font-semibold ${pnlColor(op.netPnl)}`}>{usd(op.netPnl, true)}</td>
                  <td className={`py-1.5 pr-2 text-right font-semibold ${pnlColor(op.r)}`}>{rFmt(op.r)}</td>
                  <td className="py-1.5 text-right">
                    {op.fueraDePlan && (
                      <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-600 dark:text-amber-400 text-[10px] font-sans font-bold">
                        Fuera de plan
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {!compact && plan.reglas && (
        <div className="flex items-start gap-2 text-[11px] text-slate-500 dark:text-slate-400">
          <ListChecks className="h-3.5 w-3.5 shrink-0 mt-0.5" />
          <span>{plan.reglas}</span>
        </div>
      )}
    </div>
  );
}

function Stat({ label, children }: { label: string; children: React.ReactNode }) {
  const [main, ...rest] = React.Children.toArray(children);
  return (
    <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200/60 dark:border-slate-800">
      <div className="text-[10px] uppercase tracking-wider font-semibold text-slate-500 dark:text-slate-400">{label}</div>
      <div className="text-lg font-extrabold font-mono">{main}</div>
      {rest}
    </div>
  );
}

function Sub({ children }: { children: React.ReactNode }) {
  return <div className="text-[10px] text-slate-400 font-mono mt-0.5">{children}</div>;
}

// ─── Editor de plan ─────────────────────────────────────────────────────────

function PlanEditor({
  initial,
  accounts,
  otherPlans,
  onClose,
  onSave,
}: {
  initial: TradingPlan;
  accounts: Account[];
  otherPlans: TradingPlan[];
  onClose: () => void;
  onSave: (plan: TradingPlan) => Promise<string | null>;
}) {
  const [plan, setPlan] = React.useState<TradingPlan>(initial);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const set = <K extends keyof TradingPlan>(k: K, v: TradingPlan[K]) => setPlan((p) => ({ ...p, [k]: v }));
  const num = (v: string) => (v.trim() === "" ? null : Number(v.replace(",", ".")));
  const assigned = (id: string) => plan.asignaciones.find((a) => a.accountId === id);
  const usedElsewhere = (id: string) => otherPlans.find((p) => p.asignaciones.some((a) => a.accountId === id));

  const toggleAccount = (id: string) => {
    set(
      "asignaciones",
      assigned(id)
        ? plan.asignaciones.filter((a) => a.accountId !== id)
        : [...plan.asignaciones, { accountId: id, desde: currentTradingDayKey() }]
    );
  };

  const handleSave = async () => {
    if (!plan.nombre.trim()) return setError("Ponle un nombre al plan.");
    if (!(plan.riesgoPorOperacion > 0)) return setError("El riesgo por operación debe ser mayor que 0.");
    if (!(plan.muestraOperaciones > 0)) return setError("La muestra debe tener al menos 1 operación.");
    setSaving(true);
    const err = await onSave(plan);
    setSaving(false);
    if (err) setError(err);
  };

  const input =
    "w-full text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 focus:outline-none focus:ring-2 focus:ring-indigo-500";
  const label = "text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider";

  return createPortal(
    <div
      className="fixed inset-0 z-[9999] flex items-center justify-center p-4 sm:p-6 bg-slate-950/75 backdrop-blur-md animate-fadeIn overflow-y-auto"
      onClick={onClose}
    >
      <div
        className="relative w-full max-w-lg my-auto rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl p-6 text-slate-900 dark:text-slate-100 space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
          <h3 className="text-base font-bold flex items-center gap-2">
            <Target className="h-5 w-5 text-indigo-500" /> Plan de trading
          </h3>
          <button onClick={onClose} className="p-1 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="col-span-2 space-y-1">
            <label className={label}>Nombre</label>
            <input className={input} value={plan.nombre} onChange={(e) => set("nombre", e.target.value)} />
          </div>
          <div className="space-y-1">
            <label className={label}>Riesgo por operación (1 R, $)</label>
            <input className={input} inputMode="decimal" value={plan.riesgoPorOperacion}
              onChange={(e) => set("riesgoPorOperacion", num(e.target.value) ?? 0)} />
          </div>
          <div className="space-y-1">
            <label className={label}>Margen sobre el stop ($)</label>
            <input className={input} inputMode="decimal" value={plan.toleranciaUsd}
              onChange={(e) => set("toleranciaUsd", num(e.target.value) ?? 0)} />
          </div>
          <div className="space-y-1">
            <label className={label}>Muestra (balas)</label>
            <input className={input} inputMode="numeric" value={plan.muestraOperaciones}
              onChange={(e) => set("muestraOperaciones", Math.round(num(e.target.value) ?? 0))} />
          </div>
          <div className="space-y-1">
            <label className={label}>Objetivo de la prueba ($)</label>
            <input className={input} inputMode="decimal" value={plan.objetivoUsd ?? ""} placeholder="opcional"
              onChange={(e) => set("objetivoUsd", num(e.target.value))} />
          </div>
          <div className="space-y-1">
            <label className={label}>Consistencia máx. (%)</label>
            <input className={input} inputMode="decimal" value={plan.consistenciaPct ?? ""} placeholder="opcional"
              onChange={(e) => set("consistenciaPct", num(e.target.value))} />
          </div>
          <div className="space-y-1">
            <label className={label}>Máx. operaciones / día</label>
            <input className={input} inputMode="numeric" value={plan.maxOpsDia ?? ""} placeholder="sin límite"
              onChange={(e) => set("maxOpsDia", num(e.target.value))} />
          </div>
          <div className="space-y-1">
            <label className={label}>Setup</label>
            <input className={input} value={plan.setup ?? ""} onChange={(e) => set("setup", e.target.value || null)} />
          </div>
          <div className="col-span-2 space-y-1">
            <label className={label}>Reglas / notas</label>
            <textarea className={`${input} min-h-[60px]`} value={plan.reglas ?? ""}
              onChange={(e) => set("reglas", e.target.value || null)} />
          </div>
        </div>

        <div className="space-y-2">
          <label className={label}>Cuentas que siguen este plan</label>
          {accounts.length === 0 && <p className="text-xs text-slate-400">No hay cuentas activas.</p>}
          {accounts.map((acc) => {
            const a = assigned(acc.id);
            const other = usedElsewhere(acc.id);
            return (
              <div key={acc.id} className="flex items-center justify-between gap-3 p-2.5 rounded-lg border border-slate-200 dark:border-slate-800">
                <label className={`flex items-center gap-2 text-sm ${other ? "opacity-50" : "cursor-pointer"}`}>
                  <input type="checkbox" checked={!!a} disabled={!!other} onChange={() => toggleAccount(acc.id)} />
                  <span>{acc.nombre || acc.id}</span>
                  {other && <span className="text-[10px] text-slate-400">(en “{other.nombre}”)</span>}
                </label>
                {a && (
                  <span className="flex items-center gap-1.5 text-[11px] text-slate-500">
                    <select
                      value={assignmentPhase(a)}
                      onChange={(e) =>
                        set(
                          "asignaciones",
                          plan.asignaciones.map((x) =>
                            x.accountId === acc.id ? { ...x, fase: Number(e.target.value) === 2 ? 2 : 1 } : x
                          )
                        )
                      }
                      className="text-xs rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-1.5 py-1"
                    >
                      <option value={1}>Fase 1</option>
                      <option value={2}>Fase 2</option>
                    </select>
                    <select
                      value={a.resultado ?? ""}
                      title="Resultado del intento. Automático: pasada al llegar al objetivo (fase 1) o a la safezone (fase 2); quemada si la cuenta se liquida o se resetea."
                      onChange={(e) =>
                        set(
                          "asignaciones",
                          plan.asignaciones.map((x) =>
                            x.accountId === acc.id
                              ? { ...x, resultado: (e.target.value || undefined) as AttemptResult | undefined }
                              : x
                          )
                        )
                      }
                      className="text-xs rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-1.5 py-1"
                    >
                      <option value="">Automático</option>
                      <option value="en_curso">En curso</option>
                      <option value="pasada">Pasada</option>
                      <option value="quemada">Quemada</option>
                    </select>
                    desde
                    <input
                      type="date"
                      value={a.desde}
                      onChange={(e) =>
                        set("asignaciones", plan.asignaciones.map((x) => (x.accountId === acc.id ? { ...x, desde: e.target.value } : x)))
                      }
                      className="text-xs rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-1.5 py-1"
                    />
                  </span>
                )}
              </div>
            );
          })}
          <p className="text-[10px] text-slate-400">
            Las operaciones de la cuenta desde esa fecha cuentan en el plan. Fase 1 = evaluación (objetivo y consistencia); fase 2 = cuenta fondeada hasta crear la safezone. El resultado se detecta solo; márcalo a mano solo si la app se equivoca.
          </p>
        </div>

        {error && <div className="text-xs text-rose-500">{error}</div>}

        <div className="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
          <button onClick={onClose} className="px-4 py-2 rounded-xl text-xs font-semibold bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 cursor-pointer">
            Cancelar
          </button>
          <button onClick={handleSave} disabled={saving}
            className="px-4 py-2 rounded-xl text-xs font-bold bg-indigo-500 hover:bg-indigo-600 text-white disabled:opacity-60 cursor-pointer">
            {saving ? "Guardando..." : "Guardar plan"}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}

// ─── Panel principal ────────────────────────────────────────────────────────

interface TradingPlanPanelProps {
  plans: TradingPlan[];
  tableMissing: boolean;
  accounts: Account[]; // cuentas activas
  allAccounts: Account[];
  selectedAccountId?: string; // una cuenta concreta; sin valor, todas
  operations: Operation[];
  userId: string;
  readOnly?: boolean;
  compact?: boolean; // dashboard: solo las tarjetas de progreso
  onPlansChanged: () => Promise<void> | void;
  onOpenFull?: () => void;
}

export function TradingPlanPanel({
  plans,
  tableMissing,
  accounts,
  allAccounts,
  selectedAccountId,
  operations,
  userId,
  readOnly,
  compact,
  onPlansChanged,
  onOpenFull,
}: TradingPlanPanelProps) {
  const [editing, setEditing] = React.useState<TradingPlan | null>(null);

  const accountMap = React.useMemo(
    () => Object.fromEntries(allAccounts.map((a) => [a.id, a])) as Record<string, Account>,
    [allAccounts]
  );

  // Todos los intentos (cuentas asignadas y sus resets archivados) y las estadísticas que salen de ellos
  const attempts = React.useMemo(() => listAttempts(plans, allAccounts, operations), [plans, allAccounts, operations]);
  const stats = React.useMemo(() => computePlanStats(attempts), [attempts]);

  // Con una cuenta elegida, solo la suya. Si no, una tarjeta por cuenta asignada (solo cuentas existentes; los resets archivados van al historial)
  const cards = React.useMemo(
    () =>
      attempts
        .filter((at) =>
          selectedAccountId
            ? at.assignment.accountId === selectedAccountId
            : at.reset === null && accountMap[at.assignment.accountId]
        )
        .map((at) => ({ key: at.key, plan: at.plan, account: at.account!, progress: at.progress, attempt: at })),
    [attempts, accountMap, selectedAccountId]
  );

  // Evaluaciones aprobadas con su cuenta fondeada ya sincronizada: proponer la fase 2
  const offers = React.useMemo(
    () =>
      readOnly
        ? []
        : findPhase2Offers(plans, allAccounts, operations).filter(
            (o) => !selectedAccountId || o.desde.id === selectedAccountId || o.hacia.id === selectedAccountId
          ),
    [plans, allAccounts, operations, readOnly, selectedAccountId]
  );
  const [offerError, setOfferError] = React.useState<string | null>(null);

  const acceptOffer = async (o: Phase2Offer) => {
    setOfferError(null);
    const res = await savePlan({
      ...o.plan,
      asignaciones: [
        ...o.plan.asignaciones,
        { accountId: o.hacia.id, desde: currentTradingDayKey(), fase: 2, vieneDe: o.desde.id },
      ],
    });
    if (!res.success) return setOfferError(res.error || "No se pudo pasar a fase 2.");
    await onPlansChanged();
  };

  // Intentos terminados: cuentas quemadas y evaluaciones que ya continúan en fase 2.
  // La fondeada con la safezone creada sigue a la vista: se sigue operando en ella.
  const continuadas = new Set(plans.flatMap((p) => p.asignaciones.map((a) => a.vieneDe).filter(Boolean)));
  const terminada = (c: (typeof cards)[number]) =>
    !selectedAccountId && (c.attempt.resultado === "quemada" || continuadas.has(c.account.id));
  const visibleCards = cards.filter((c) => !terminada(c));
  const finishedCards = cards.filter(terminada);

  const offersBox = offers.length > 0 && (
    <div className="space-y-2">
      {offers.map((o) => (
        <div
          key={o.hacia.id}
          className="rounded-2xl border border-sky-500/30 bg-sky-500/10 p-3.5 text-xs text-sky-900 dark:text-sky-200 flex items-center justify-between gap-3 flex-wrap"
        >
          <span className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 shrink-0" />
            <span>
              <strong>{o.desde.nombre || o.desde.id}</strong> superó la fase 1. ¿Continuar “{o.plan.nombre}” en{" "}
              <strong>fase 2 (safezone)</strong> con <strong>{o.hacia.nombre || o.hacia.id}</strong>?
            </span>
          </span>
          <button
            onClick={() => acceptOffer(o)}
            className="px-3 py-1.5 rounded-xl text-xs font-bold bg-sky-500 hover:bg-sky-600 text-white flex items-center gap-1.5 cursor-pointer"
          >
            Pasar a fase 2 <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </div>
      ))}
      {offerError && <div className="text-xs text-rose-500">{offerError}</div>}
    </div>
  );

  const newPlan = () =>
    setEditing({ ...PLAN_PRESET, id: crypto.randomUUID(), userId, asignaciones: [] });

  const handleSave = async (plan: TradingPlan): Promise<string | null> => {
    const res = await savePlan(plan);
    if (!res.success) return res.error || "No se pudo guardar el plan.";
    setEditing(null);
    await onPlansChanged();
    return null;
  };

  const handleDelete = async (plan: TradingPlan) => {
    if (!window.confirm(`¿Borrar el plan "${plan.nombre}"? Las operaciones no se tocan.`)) return;
    const res = await deletePlan(plan.id, userId);
    if (!res.success) window.alert(res.error);
    await onPlansChanged();
  };

  if (tableMissing) {
    if (compact) return null;
    return (
      <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4 text-xs text-amber-800 dark:text-amber-300 flex items-start gap-2.5">
        <Database className="h-4 w-4 shrink-0 mt-0.5" />
        <span>
          Falta crear la tabla de planes en Supabase. Ejecuta el archivo <code className="font-mono">supabase_plans.sql</code> en
          Supabase → SQL Editor y recarga la página.
        </span>
      </div>
    );
  }

  const noPlanBox = selectedAccountId && plans.length > 0 && cards.length === 0 && (
    <div className="rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 p-4 text-xs text-slate-500 dark:text-slate-400 flex items-center justify-center gap-3 flex-wrap">
      <span>
        <strong>{accountMap[selectedAccountId]?.nombre || selectedAccountId}</strong> no sigue ningún plan.
      </span>
      {compact && !readOnly && (
        <button onClick={onOpenFull} className="font-semibold text-indigo-500 hover:text-indigo-600 cursor-pointer">
          Ver mis planes
        </button>
      )}
    </div>
  );

  if (compact) {
    if (noPlanBox) {
      return (
        <div className="space-y-3">
          {offersBox}
          {noPlanBox}
        </div>
      );
    }
    if (visibleCards.length === 0 && !offersBox) {
      if (readOnly) return null;
      return (
        <button
          onClick={onOpenFull}
          className="w-full rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 p-4 text-xs text-slate-500 dark:text-slate-400 hover:border-indigo-400 hover:text-indigo-500 transition-colors flex items-center justify-center gap-2 cursor-pointer"
        >
          <Plus className="h-4 w-4" /> Crea tu plan de trading (riesgo fijo y muestra de operaciones) para seguirlo aquí
        </button>
      );
    }
    return (
      <div className="space-y-3">
        {offersBox}
        {visibleCards.map((c) => (
          <PlanProgressCard key={c.key} plan={c.plan} account={c.account} progress={c.progress} attempt={c.attempt} compact />
        ))}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
            <Crosshair className="h-4 w-4 text-indigo-500" /> Mi plan de trading
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Riesgo fijo por operación, disparos contados en bloques de N sin tope, y tus estadísticas por cuenta y por fase.
          </p>
        </div>
        {!readOnly && (
          <button
            onClick={newPlan}
            className="px-3.5 py-2 rounded-xl text-xs font-bold bg-indigo-500 hover:bg-indigo-600 text-white flex items-center gap-1.5 cursor-pointer shadow-sm"
          >
            <Plus className="h-3.5 w-3.5" /> Nuevo plan
          </button>
        )}
      </div>

      {plans.length === 0 && (
        <div className="rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 p-6 text-center text-xs text-slate-500 dark:text-slate-400">
          {readOnly
            ? "Este trader no tiene planes."
            : "Aún no tienes ningún plan. Pulsa “Nuevo plan”: viene relleno con el método de 10 operaciones de 100 $ en una LucidFlex 25k."}
        </div>
      )}

      {/* Lista de planes */}
      {plans.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {plans.map((plan) => (
            <div key={plan.id} className="flex items-center gap-2 pl-3 pr-1.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-xs">
              <span className="font-semibold text-slate-800 dark:text-slate-200">{plan.nombre}</span>
              <span className="text-slate-400 font-mono">
                {usd(plan.riesgoPorOperacion)} × {plan.muestraOperaciones} · {plan.asignaciones.length} cuenta(s)
              </span>
              {!readOnly && (
                <>
                  <button onClick={() => setEditing(plan)} title="Editar" className="p-1 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">
                    <Edit3 className="h-3.5 w-3.5 text-slate-500" />
                  </button>
                  <button onClick={() => handleDelete(plan)} title="Borrar" className="p-1 rounded-lg hover:bg-rose-500/10 cursor-pointer">
                    <Trash2 className="h-3.5 w-3.5 text-rose-500" />
                  </button>
                </>
              )}
            </div>
          ))}
        </div>
      )}

      {!selectedAccountId && plans.length > 0 && cards.length === 0 && (
        <p className="text-xs text-slate-500 dark:text-slate-400">Asigna una cuenta a un plan (botón editar) para ver su progreso.</p>
      )}

      {attempts.length > 0 && <PlanStatsPanel stats={stats} attempts={attempts} />}

      {offersBox}
      {noPlanBox}

      {visibleCards.map((c) => (
        <PlanProgressCard key={c.key} plan={c.plan} account={c.account} progress={c.progress} attempt={c.attempt} />
      ))}

      {finishedCards.length > 0 && (
        <details className="group">
          <summary className="cursor-pointer text-xs font-semibold text-slate-500 dark:text-slate-400 hover:text-indigo-500 select-none">
            Cuentas terminadas ({finishedCards.length}) — quemadas o que ya pasaron a fase 2
          </summary>
          <div className="space-y-3 mt-3">
            {finishedCards.map((c) => (
              <PlanProgressCard key={c.key} plan={c.plan} account={c.account} progress={c.progress} attempt={c.attempt} />
            ))}
          </div>
        </details>
      )}

      {editing && (
        <PlanEditor
          initial={editing}
          accounts={accounts}
          otherPlans={plans.filter((p) => p.id !== editing.id)}
          onClose={() => setEditing(null)}
          onSave={handleSave}
        />
      )}
    </div>
  );
}
