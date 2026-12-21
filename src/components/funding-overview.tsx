import * as React from "react";
import { Building2, Filter, Wallet } from "lucide-react";
import type { FundingStats } from "@/lib/funding";

const CARD = "p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm";
const GOOD = "text-emerald-600 dark:text-emerald-400";
const BAD = "text-rose-600 dark:text-rose-400";
const WARN = "text-amber-600 dark:text-amber-400";
const PLAIN = "text-slate-900 dark:text-slate-100";

const usd = (n: number) =>
  `${n < 0 ? "-" : ""}$${Math.abs(n).toLocaleString("es-ES", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const pct = (n: number | null) => (n === null ? "—" : `${n.toFixed(0)} %`);

function Title({ icon: Icon, children }: { icon: typeof Wallet; children: React.ReactNode }) {
  return (
    <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
      <Icon className="h-4 w-4 text-emerald-500" />
      {children}
    </h3>
  );
}

function Stat({ label, value, tone = PLAIN, note }: { label: string; value: string; tone?: string; note?: string }) {
  return (
    <div className="min-w-0">
      <div className="text-[11px] text-slate-500 dark:text-slate-400">{label}</div>
      <div className={`mt-0.5 text-lg font-black font-mono ${tone}`}>{value}</div>
      {note && <div className="text-[11px] text-slate-500 dark:text-slate-400">{note}</div>}
    </div>
  );
}

function Row({ label, value, tone = PLAIN }: { label: string; value: string | number; tone?: string }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="text-slate-500 dark:text-slate-400">{label}</span>
      <span className={`font-mono font-semibold ${tone}`}>{value}</span>
    </div>
  );
}

interface FundingOverviewProps {
  stats: FundingStats;
  byFirm: { empresa: string; stats: FundingStats }[];
  outOfPocket: number;
}

export function FundingOverview({ stats, byFirm, outOfPocket }: FundingOverviewProps) {
  const steps = [
    {
      label: "Exámenes comprados",
      value: stats.comprados,
      note: [`${stats.enCurso} en curso`, stats.resets > 0 && `${stats.resets} por reset`].filter(Boolean).join(" · "),
    },
    { label: "Aprobados", value: stats.aprobados, note: `${stats.quemados} quemados` },
    {
      label: "Fondeadas",
      value: stats.fondeadas,
      note: `${stats.fondeadasActivas} activas · ${stats.fondeadasQuemadas} quemadas`,
    },
    { label: "Con retiro cobrado", value: stats.conRetiro, note: "cuentas que han pagado" },
  ];
  const reinvested = Math.max(0, stats.gastado - outOfPocket);
  const roi = stats.gastado > 0 ? (stats.neto / stats.gastado) * 100 : null;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <section className={`${CARD} space-y-4`}>
          <Title icon={Filter}>De examen a retiro</Title>
          <div className="space-y-3">
            {steps.map((s) => (
              <div key={s.label} className="space-y-1">
                <div className="flex items-baseline justify-between gap-3 text-xs">
                  <span className="text-slate-700 dark:text-slate-300">
                    {s.label} <span className="text-[11px] text-slate-500 dark:text-slate-400">({s.note})</span>
                  </span>
                  <span className="font-mono font-black text-base text-slate-900 dark:text-slate-100">{s.value}</span>
                </div>
                <div className="h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                  <div
                    className="h-full rounded-full bg-emerald-500"
                    style={{ width: `${stats.comprados > 0 ? Math.min(100, (s.value / stats.comprados) * 100) : 0}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
          <div className="grid grid-cols-2 gap-4 pt-3 border-t border-slate-100 dark:border-slate-800">
            <Stat label="Aprobación" value={pct(stats.pctAprobacion)} note="de los exámenes terminados" />
            <Stat
              label="Coste por fondeada"
              value={stats.costePorFondeada === null ? "—" : usd(stats.costePorFondeada)}
              note="sin contar plataforma"
            />
          </div>
        </section>

        <section className={`${CARD} space-y-4`}>
          <Title icon={Wallet}>Dinero</Title>
          <div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400">Neto (cobrado − gastado)</div>
            <div className={`text-3xl font-black font-mono ${stats.neto >= 0 ? GOOD : WARN}`}>
              {stats.neto > 0 ? "+" : ""}
              {usd(stats.neto)}
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              {roi === null ? "Sin gastos todavía" : `ROI ${roi > 0 ? "+" : ""}${roi.toFixed(0)} %`}
              {stats.porRecuperar > 0 && ` · faltan ${usd(stats.porRecuperar)} por recuperar`}
            </div>
          </div>
          <div className="grid grid-cols-2 gap-4 pt-3 border-t border-slate-100 dark:border-slate-800">
            <Stat label="Retiros cobrados" value={usd(stats.cobrado)} tone={GOOD} />
            <Stat label="Retiros en proceso" value={usd(stats.enProceso)} note="aún no suman en el neto" />
            <Stat label="Gastado" value={usd(stats.gastado)} tone={BAD} />
            <Stat label="De tu bolsillo" value={usd(outOfPocket)} note={`${usd(reinvested)} reinvertidos de retiros`} />
          </div>
        </section>
      </div>

      <section className={`${CARD} space-y-4`}>
        <Title icon={Building2}>Por empresa</Title>
        {byFirm.length === 0 ? (
          <p className="py-6 text-center text-xs text-slate-500 dark:text-slate-400">
            Aquí saldrá cada empresa cuando haya algún gasto o retiro.
          </p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
            {byFirm.map(({ empresa, stats: f }) => (
              <div
                key={empresa}
                className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-100 dark:border-slate-800 text-xs space-y-3"
              >
                <div className="flex items-baseline justify-between gap-2">
                  <span className="font-bold text-sm text-slate-900 dark:text-slate-100">{empresa}</span>
                  <span className={`font-mono font-black text-sm ${f.neto >= 0 ? GOOD : WARN}`}>
                    {f.neto > 0 ? "+" : ""}
                    {usd(f.neto)}
                  </span>
                </div>
                <div className="space-y-1">
                  <Row label="Exámenes comprados" value={f.comprados} />
                  <Row label="Aprobados" value={f.aprobados} />
                  <Row label="Quemados" value={f.quemados} />
                  <Row label="Aprobación" value={pct(f.pctAprobacion)} />
                  <Row label="Fondeadas activas" value={f.fondeadasActivas} />
                  <Row label="Fondeadas quemadas" value={f.fondeadasQuemadas} />
                </div>
                <div className="space-y-1 pt-2 border-t border-slate-200 dark:border-slate-700">
                  <Row label="Gastado" value={usd(f.gastado)} tone={BAD} />
                  <Row label="Cobrado" value={usd(f.cobrado)} tone={GOOD} />
                  {f.enProceso > 0 && <Row label="En proceso" value={usd(f.enProceso)} />}
                  <Row label="Por recuperar" value={usd(f.porRecuperar)} tone={f.porRecuperar > 0 ? WARN : PLAIN} />
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
