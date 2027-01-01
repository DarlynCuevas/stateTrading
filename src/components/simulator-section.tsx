"use client";

import * as React from "react";
import { FlaskConical, Trophy, Target, ShieldAlert, CalendarDays, Trash2 } from "lucide-react";
import type { Account } from "@/lib/operations";
import type { ParsedTrade } from "@/lib/types";
import type { UserProfile } from "@/lib/team-sync";
import { updateSimulatedExam, deleteSimulatedAccount } from "@/lib/team-sync";
import { getFirmRules, getDefaultDrawdownMax } from "@/lib/account-rules";
import { tradingDayKey, currentTradingDayKey } from "@/lib/trading-day";
import { TradesTable } from "@/components/trades-table";

const money = (n: number) =>
  n.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2 });
const signed = (n: number) => `${n >= 0 ? "+" : "−"}${money(Math.abs(n)).replace("-", "")}`;

interface SimulatorSectionProps {
  /** Cuentas simuladas del trader que se está viendo. */
  accounts: Account[];
  /** Cuentas simuladas de todo el equipo (tabla de competiciones). */
  teamAccounts: Account[];
  teamMembers: UserProfile[];
  /** Operaciones simuladas (real = false) del trader que se está viendo. */
  trades: ParsedTrade[];
  userId: string;
  readOnly?: boolean;
  onUpdateTrade?: (tradeId: string, updates: Partial<ParsedTrade>) => Promise<void>;
  onChanged?: () => void;
}

export function SimulatorSection({
  accounts,
  teamAccounts,
  teamMembers,
  trades,
  userId,
  readOnly = false,
  onUpdateTrade,
  onChanged,
}: SimulatorSectionProps) {
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const selected =
    accounts.find((a) => a.id === selectedId) ??
    accounts.find((a) => !a.competicionId) ??
    accounts[0] ??
    null;

  const selectedTrades = React.useMemo(
    () => (selected ? trades.filter((t) => t.cuentaId === selected.id) : []),
    [trades, selected]
  );

  const competitions = React.useMemo(() => {
    const byId = new Map<string, Account[]>();
    for (const a of teamAccounts) {
      if (!a.competicionId || a.activa === false) continue;
      byId.set(a.competicionId, [...(byId.get(a.competicionId) ?? []), a]);
    }
    return [...byId.entries()].map(([id, rows]) => ({
      id,
      nombre: rows.find((r) => r.competicionNombre)?.competicionNombre || "Competición",
      rows: [...rows].sort(
        (x, y) => y.balance - y.balanceInicial - (x.balance - x.balanceInicial)
      ),
    }));
  }, [teamAccounts]);

  const memberName = (a: Account) => {
    const m = teamMembers.find((t) => t.id === a.userId);
    return m?.nombre || m?.alias || m?.email || "Compañero";
  };

  if (accounts.length === 0 && competitions.length === 0) {
    return (
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 text-center space-y-2">
        <FlaskConical className="h-8 w-8 mx-auto text-cyan-500" />
        <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
          Aún no hay cuentas simuladas
        </h3>
        <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
          Abre TradingView con Paper Trading activo y deja el sincronizador abierto:
          tus cuentas de simulación y competiciones aparecerán aquí solas.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Tarjetas de cuentas simuladas */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {accounts.map((a) => {
          const beneficio = a.balance - a.balanceInicial;
          const esCompeticion = Boolean(a.competicionId);
          const quemada =
            a.distanciaDrawdown != null && a.distanciaDrawdown <= 0 && !esCompeticion;
          return (
            <button
              key={a.id}
              onClick={() => setSelectedId(a.id)}
              className={`text-left rounded-2xl border p-4 bg-white dark:bg-slate-900 transition-colors cursor-pointer ${
                selected?.id === a.id
                  ? "border-cyan-500 ring-1 ring-cyan-500/40"
                  : "border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-bold text-slate-900 dark:text-slate-100 truncate">
                  {a.nombre}
                </span>
                <span
                  className={`shrink-0 px-2 py-0.5 rounded-full text-[10px] font-bold ${
                    esCompeticion
                      ? "bg-amber-500/10 text-amber-600 dark:text-amber-400"
                      : "bg-cyan-500/10 text-cyan-600 dark:text-cyan-400"
                  }`}
                >
                  {esCompeticion ? "Competición" : a.firmaObjetivo ? `Examen ${a.firmaObjetivo}` : "Examen"}
                </span>
              </div>
              <div className="mt-3 text-xl font-bold font-mono text-slate-900 dark:text-slate-100">
                {money(a.balance)}
              </div>
              <div className="mt-1 flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                <span>Inicial {money(a.balanceInicial)}</span>
                <span className={`font-mono font-bold ${beneficio >= 0 ? "text-emerald-500" : "text-rose-500"}`}>
                  {signed(beneficio)}
                </span>
              </div>
              {quemada && (
                <div className="mt-2 text-[11px] font-bold text-rose-500">
                  Drawdown perforado: simulación quemada
                </div>
              )}
            </button>
          );
        })}
      </div>

      {/* Eliminar la simulación seleccionada (solo cuentas propias) */}
      {selected && !readOnly && (
        <DeleteSimulationPanel
          account={selected}
          userId={userId}
          onDeleted={() => {
            setSelectedId(null);
            onChanged?.();
          }}
        />
      )}

      {/* Examen de la cuenta seleccionada */}
      {selected && !selected.competicionId && (
        <ExamPanel
          account={selected}
          trades={selectedTrades}
          userId={userId}
          readOnly={readOnly}
          onChanged={onChanged}
        />
      )}

      {/* Competiciones del equipo */}
      {competitions.map((comp) => (
        <section
          key={comp.id}
          className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3"
        >
          <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
            <Trophy className="h-4 w-4 text-amber-500" /> {comp.nombre}
          </h3>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-slate-500 dark:text-slate-400 border-b border-slate-100 dark:border-slate-800">
                  <th className="py-2 pr-2 font-semibold">#</th>
                  <th className="py-2 pr-2 font-semibold">Trader</th>
                  <th className="py-2 pr-2 font-semibold">Cuenta</th>
                  <th className="py-2 pr-2 font-semibold text-right">Saldo</th>
                  <th className="py-2 font-semibold text-right">Beneficio</th>
                </tr>
              </thead>
              <tbody>
                {comp.rows.map((a, i) => {
                  const beneficio = a.balance - a.balanceInicial;
                  const esMia = a.userId === userId;
                  return (
                    <tr
                      key={a.id}
                      className={`border-b border-slate-50 dark:border-slate-800/60 ${
                        esMia ? "bg-cyan-500/5 font-semibold" : ""
                      }`}
                    >
                      <td className="py-2 pr-2 font-mono">{i + 1}</td>
                      <td className="py-2 pr-2">{memberName(a)}{esMia ? " (tú)" : ""}</td>
                      <td className="py-2 pr-2 text-slate-500 dark:text-slate-400">{a.nombre}</td>
                      <td className="py-2 pr-2 text-right font-mono">{money(a.balance)}</td>
                      <td className={`py-2 text-right font-mono font-bold ${beneficio >= 0 ? "text-emerald-500" : "text-rose-500"}`}>
                        {signed(beneficio)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="text-[11px] text-slate-400">
            Cada compañero sube su cuenta con su sincronizador; el saldo se actualiza
            en cada sincronización y las operaciones cuando esa cuenta está activa en su TradingView.
          </p>
        </section>
      ))}

      {/* Operaciones auditables de la cuenta seleccionada */}
      {selected && (
        <section className="space-y-3">
          <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
            Operaciones · {selected.nombre}
          </h3>
          {selectedTrades.length > 0 ? (
            <TradesTable
              trades={selectedTrades}
              onUpdateTrade={onUpdateTrade}
              accountMap={{ [selected.id]: { nombre: selected.nombre } }}
              readOnly={readOnly}
            />
          ) : (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Sin operaciones todavía. Se recogerán cuando operes con esta cuenta
              activa en TradingView y el sincronizador esté abierto.
            </p>
          )}
        </section>
      )}
    </div>
  );
}

function ExamPanel({
  account,
  trades,
  userId,
  readOnly,
  onChanged,
}: {
  account: Account;
  trades: ParsedTrade[];
  userId: string;
  readOnly: boolean;
  onChanged?: () => void;
}) {
  const tamano = account.tamano || account.balanceInicial;
  const [firma, setFirma] = React.useState(account.firmaObjetivo || "Apex");
  const [tamanoSel, setTamanoSel] = React.useState(String(tamano));
  const [inicio, setInicio] = React.useState(
    account.examenInicio || currentTradingDayKey()
  );
  const [plazo, setPlazo] = React.useState(String(account.examenPlazoDias || 14));
  const [guardando, setGuardando] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  // Sin key en el padre (remontar duplicaba el panel en pantalla): al cambiar
  // de cuenta se sincroniza el formulario con los datos de la nueva.
  React.useEffect(() => {
    setFirma(account.firmaObjetivo || "Apex");
    setTamanoSel(String(account.tamano || account.balanceInicial));
    setInicio(account.examenInicio || currentTradingDayKey());
    setPlazo(String(account.examenPlazoDias || 14));
    setError(null);
  }, [account.id, account.firmaObjetivo, account.tamano, account.balanceInicial, account.examenInicio, account.examenPlazoDias]);

  const reglas = getFirmRules(account.firmaObjetivo || firma, tamano, false);
  const beneficio = account.balance - account.balanceInicial;
  const drawdownMax = account.reglas?.drawdownMax ?? getDefaultDrawdownMax(tamano);
  const drawdownRestante =
    account.distanciaDrawdown ??
    (account.nivelLiquidacion != null
      ? account.balance - account.nivelLiquidacion
      : drawdownMax + beneficio);

  // Consistencia: mejor día frente al objetivo (Lucid sube el objetivo si se pasa)
  const porDia = new Map<string, number>();
  for (const t of trades) {
    const dia = tradingDayKey(t.closeTime || t.openTime);
    porDia.set(dia, (porDia.get(dia) ?? 0) + (t.netPnl || 0));
  }
  const mejorDia = Math.max(0, ...porDia.values());
  const limiteDia = (reglas.objetivoUsd * reglas.consistenciaPct) / 100;
  const objetivoEfectivo = reglas.consistenciaSubeObjetivo
    ? Math.max(reglas.objetivoUsd, mejorDia / (reglas.consistenciaPct / 100))
    : reglas.objetivoUsd;
  const faltaObjetivo = Math.max(0, objetivoEfectivo - beneficio);
  const progreso = Math.min(100, Math.max(0, (beneficio / objetivoEfectivo) * 100));

  const diasTranscurridos = account.examenInicio
    ? Math.max(
        0,
        Math.round(
          (Date.parse(currentTradingDayKey()) - Date.parse(account.examenInicio)) / 86400000
        )
      )
    : null;
  const diasRestantes =
    diasTranscurridos != null && account.examenPlazoDias
      ? account.examenPlazoDias - diasTranscurridos
      : null;

  const guardar = async () => {
    setGuardando(true);
    setError(null);
    const res = await updateSimulatedExam(account.id, userId, {
      firmaObjetivo: firma,
      tamano: Number(tamanoSel),
      examenInicio: inicio || null,
      examenPlazoDias: Number(plazo) > 0 ? Number(plazo) : null,
    });
    setGuardando(false);
    if (!res.success) {
      setError(
        res.error?.includes("firma_objetivo") || res.error?.includes("column")
          ? "Falta ejecutar supabase_simulador.sql en Supabase."
          : res.error || "No se pudo guardar."
      );
      return;
    }
    onChanged?.();
  };

  const inputCls =
    "text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-200 px-2.5 py-2 focus:outline-none focus:ring-2 focus:ring-cyan-500";

  return (
    <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-4">
      <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
        <Target className="h-4 w-4 text-cyan-500" /> Examen · {account.nombre}
        {!reglas.verificado && (
          <span className="text-[10px] font-semibold text-amber-500">
            reglas {account.firmaObjetivo || firma} sin verificar con el panel
          </span>
        )}
      </h3>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 text-xs">
        <div className="rounded-xl bg-slate-50 dark:bg-slate-800/40 p-3">
          <div className="text-slate-500 dark:text-slate-400 font-semibold">Objetivo</div>
          <div className="mt-1 font-mono font-bold text-slate-900 dark:text-slate-100">
            {money(objetivoEfectivo)}
          </div>
          <div className="mt-2 h-2 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
            <div className="h-full bg-emerald-500" style={{ width: `${progreso}%` }} />
          </div>
          <div className="mt-1 text-slate-500 dark:text-slate-400">
            {faltaObjetivo > 0 ? `Te faltan ${money(faltaObjetivo)}` : "Objetivo alcanzado"}
          </div>
        </div>
        <div className="rounded-xl bg-slate-50 dark:bg-slate-800/40 p-3">
          <div className="text-slate-500 dark:text-slate-400 font-semibold flex items-center gap-1">
            <ShieldAlert className="h-3 w-3" /> Drawdown restante
          </div>
          <div className={`mt-1 font-mono font-bold ${drawdownRestante > 0 ? "text-slate-900 dark:text-slate-100" : "text-rose-500"}`}>
            {money(Math.max(0, drawdownRestante))}
          </div>
          <div className="mt-1 text-slate-500 dark:text-slate-400">
            de {money(drawdownMax)} · trailing EOD
            {account.nivelLiquidacion != null && ` · quema en ${money(account.nivelLiquidacion)}`}
          </div>
        </div>
        <div className="rounded-xl bg-slate-50 dark:bg-slate-800/40 p-3">
          <div className="text-slate-500 dark:text-slate-400 font-semibold">
            Consistencia {reglas.consistenciaPct}%
          </div>
          <div className={`mt-1 font-mono font-bold ${mejorDia > limiteDia ? "text-amber-500" : "text-slate-900 dark:text-slate-100"}`}>
            Mejor día {money(mejorDia)}
          </div>
          <div className="mt-1 text-slate-500 dark:text-slate-400">
            límite por día {money(limiteDia)}
            {reglas.consistenciaSubeObjetivo && mejorDia > limiteDia
              ? " · el objetivo ha subido"
              : ""}
          </div>
        </div>
        <div className="rounded-xl bg-slate-50 dark:bg-slate-800/40 p-3">
          <div className="text-slate-500 dark:text-slate-400 font-semibold flex items-center gap-1">
            <CalendarDays className="h-3 w-3" /> Plazo
          </div>
          <div className="mt-1 font-mono font-bold text-slate-900 dark:text-slate-100">
            {diasRestantes != null
              ? diasRestantes >= 0
                ? `${diasRestantes} días restantes`
                : "Plazo vencido"
              : "Sin configurar"}
          </div>
          <div className="mt-1 text-slate-500 dark:text-slate-400">
            {diasTranscurridos != null && account.examenPlazoDias
              ? `día ${diasTranscurridos + 1} de ${account.examenPlazoDias}`
              : "fija inicio y plazo abajo"}
          </div>
        </div>
      </div>

      {!readOnly && (
        <div className="flex flex-wrap items-end gap-3">
          <label className="space-y-1">
            <span className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400">Firma</span>
            <select value={firma} onChange={(e) => setFirma(e.target.value)} className={inputCls}>
              <option value="Apex">Apex</option>
              <option value="Lucid">Lucid</option>
            </select>
          </label>
          <label className="space-y-1">
            <span className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400">Tamaño</span>
            <select value={tamanoSel} onChange={(e) => setTamanoSel(e.target.value)} className={inputCls}>
              {[25000, 50000, 100000, 150000, 250000].map((s) => (
                <option key={s} value={s}>{s / 1000}k</option>
              ))}
            </select>
          </label>
          <label className="space-y-1">
            <span className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400">Inicio</span>
            <input type="date" value={inicio} onChange={(e) => setInicio(e.target.value)} className={inputCls} />
          </label>
          <label className="space-y-1">
            <span className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400">Plazo (días)</span>
            <input type="number" min={1} value={plazo} onChange={(e) => setPlazo(e.target.value)} className={`${inputCls} w-24`} />
          </label>
          <button
            onClick={guardar}
            disabled={guardando}
            className="px-3.5 py-2 rounded-lg bg-cyan-500 hover:bg-cyan-600 text-white text-xs font-semibold transition-colors cursor-pointer disabled:opacity-60"
          >
            {guardando ? "Guardando…" : "Guardar simulación"}
          </button>
          {error && <span className="text-xs text-rose-500">{error}</span>}
        </div>
      )}
    </section>
  );
}

function DeleteSimulationPanel({
  account,
  userId,
  onDeleted,
}: {
  account: Account;
  userId: string;
  onDeleted: () => void;
}) {
  const [confirmando, setConfirmando] = React.useState(false);
  const [eliminando, setEliminando] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  // Sin key en el padre (remontar duplicaba el botón en pantalla): al cambiar
  // de cuenta se cierra la confirmación y se limpia el error.
  React.useEffect(() => {
    setConfirmando(false);
    setError(null);
  }, [account.id]);

  const eliminar = async () => {
    setEliminando(true);
    setError(null);
    const res = await deleteSimulatedAccount(account.id, userId);
    setEliminando(false);
    if (!res.success) {
      setError(res.error || "No se pudo eliminar la simulación.");
      return;
    }
    onDeleted();
  };

  if (!confirmando) {
    return (
      <div className="flex justify-end">
        <button
          onClick={() => setConfirmando(true)}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-rose-200 dark:border-rose-500/30 text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 text-xs font-semibold transition-colors cursor-pointer"
        >
          <Trash2 className="h-3.5 w-3.5" /> Eliminar simulación
        </button>
      </div>
    );
  }

  return (
    <section className="rounded-2xl border border-rose-200 dark:border-rose-500/30 bg-rose-50 dark:bg-rose-500/5 p-4 space-y-3">
      <p className="text-xs text-slate-700 dark:text-slate-300">
        ¿Eliminar la simulación <strong>«{account.nombre}»</strong>? Se borrarán
        esta cuenta simulada y sus operaciones de la base de datos. No afecta a
        TradingView ni a tus cuentas reales de fondeo. Si la cuenta sigue
        existiendo en Paper Trading, el sincronizador la volverá a crear en la
        próxima sincronización.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <button
          onClick={eliminar}
          disabled={eliminando}
          className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold transition-colors cursor-pointer disabled:opacity-60"
        >
          <Trash2 className="h-3.5 w-3.5" />
          {eliminando ? "Eliminando…" : "Sí, eliminar simulación"}
        </button>
        <button
          onClick={() => setConfirmando(false)}
          disabled={eliminando}
          className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-60"
        >
          Cancelar
        </button>
        {error && <span className="text-xs text-rose-500">{error}</span>}
      </div>
    </section>
  );
}
