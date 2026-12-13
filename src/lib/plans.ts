import { createClient } from "@/lib/supabase/client";
import type { Account, Operation } from "./operations";
import { tradingDayKey } from "./trading-day";
import { detectPropFirm, getDefaultDrawdownMax, getTrailingLockLevel } from "./account-rules";

// ─── Tipos ──────────────────────────────────────────────────────────────────

/**
 * Fases del plan:
 *  1 = evaluación: objetivo de la prueba + consistencia.
 *  2 = cuenta fondeada: crear la safezone (saldo inicial + drawdown + 100; 25k → 26.100 $),
 *      el punto en el que el drawdown trailing se bloquea en saldo inicial + 100.
 */
export type PlanPhase = 1 | 2;

export interface PlanAssignment {
  accountId: string;
  desde: string; // día de trading AAAA-MM-DD desde el que cuenta el plan
  fase?: PlanPhase; // sin valor = 1 (asignaciones anteriores a las fases)
  vieneDe?: string; // fase 2: cuenta de evaluación de la que viene
}

export const assignmentPhase = (a: PlanAssignment): PlanPhase => (a.fase === 2 ? 2 : 1);

export interface TradingPlan {
  id: string;
  userId: string;
  nombre: string;
  riesgoPorOperacion: number; // 1 R en USD
  toleranciaUsd: number; // margen sobre el stop antes de marcar "fuera de plan" (p. ej. 5 → 105 $)
  muestraOperaciones: number;
  objetivoUsd: number | null;
  consistenciaPct: number | null;
  maxOpsDia: number | null;
  setup: string | null;
  reglas: string | null;
  asignaciones: PlanAssignment[];
}

/** Plan de partida: el método de 10 balas de 100 $ en una LucidFlex 25k (reglas oficiales). */
export const PLAN_PRESET: Omit<TradingPlan, "id" | "userId" | "asignaciones"> = {
  nombre: "Plan 10 balas",
  riesgoPorOperacion: 100,
  toleranciaUsd: 5,
  muestraOperaciones: 10,
  objetivoUsd: 1250,
  consistenciaPct: 40,
  maxOpsDia: null,
  setup: "Da Vinci",
  reglas: "Sin entradas en la apertura de NY (15:15–15:45 Madrid) ni ±15 min alrededor de noticias de EE. UU.",
};

/** Margen por defecto sobre el stop (USD) si el plan no lo tiene guardado. */
export const DEFAULT_TOLERANCE_USD = 5;

// ─── Supabase ───────────────────────────────────────────────────────────────

/* eslint-disable @typescript-eslint/no-explicit-any */
function fromRow(r: any): TradingPlan {
  return {
    id: r.id,
    userId: r.user_id,
    nombre: r.nombre,
    riesgoPorOperacion: Number(r.riesgo_por_operacion) || 100,
    toleranciaUsd: r.tolerancia_usd != null ? Number(r.tolerancia_usd) : DEFAULT_TOLERANCE_USD,
    muestraOperaciones: Number(r.muestra_operaciones) || 10,
    objetivoUsd: r.objetivo_usd != null ? Number(r.objetivo_usd) : null,
    consistenciaPct: r.consistencia_pct != null ? Number(r.consistencia_pct) : null,
    maxOpsDia: r.max_ops_dia != null ? Number(r.max_ops_dia) : null,
    setup: r.setup ?? null,
    reglas: r.reglas ?? null,
    asignaciones: Array.isArray(r.asignaciones) ? r.asignaciones : [],
  };
}

function isMissingTable(error: any): boolean {
  const msg = String(error?.message || "");
  return error?.code === "42P01" || error?.code === "PGRST205" || /trading_plans/.test(msg);
}
/* eslint-enable @typescript-eslint/no-explicit-any */

export async function loadPlans(userId: string): Promise<{ plans: TradingPlan[]; tableMissing: boolean }> {
  const supabase = createClient();
  const { data, error } = await supabase
    .from("trading_plans")
    .select("*")
    .eq("user_id", userId)
    .order("created_at", { ascending: true });
  if (error) {
    console.error("[StateTrading] Error cargando planes:", error);
    return { plans: [], tableMissing: isMissingTable(error) };
  }
  return { plans: (data || []).map(fromRow), tableMissing: false };
}

export async function savePlan(plan: TradingPlan): Promise<{ success: boolean; error?: string }> {
  const supabase = createClient();
  const row: Record<string, unknown> = {
    id: plan.id,
    user_id: plan.userId,
    nombre: plan.nombre,
    riesgo_por_operacion: plan.riesgoPorOperacion,
    muestra_operaciones: plan.muestraOperaciones,
    objetivo_usd: plan.objetivoUsd,
    consistencia_pct: plan.consistenciaPct,
    max_ops_dia: plan.maxOpsDia,
    setup: plan.setup,
    reglas: plan.reglas,
    asignaciones: plan.asignaciones,
    tolerancia_usd: plan.toleranciaUsd,
    updated_at: new Date().toISOString(),
  };
  let { error } = await supabase.from("trading_plans").upsert(row);
  // Si aún no existe la columna tolerancia_usd (falta ejecutar el SQL), se guarda el resto
  if (error && /tolerancia_usd/.test(error.message)) {
    delete row.tolerancia_usd;
    ({ error } = await supabase.from("trading_plans").upsert(row));
  }
  return error ? { success: false, error: error.message } : { success: true };
}

export async function deletePlan(id: string, userId: string): Promise<{ success: boolean; error?: string }> {
  const supabase = createClient();
  const { error } = await supabase.from("trading_plans").delete().eq("id", id).eq("user_id", userId);
  return error ? { success: false, error: error.message } : { success: true };
}

// ─── Cálculos ───────────────────────────────────────────────────────────────

/** Plan y asignación que aplican a una cuenta (una cuenta solo puede estar en un plan). */
export function findPlanForAccount(
  plans: TradingPlan[],
  accountId: string | null | undefined
): { plan: TradingPlan; assignment: PlanAssignment } | null {
  if (!accountId) return null;
  for (const plan of plans) {
    const assignment = plan.asignaciones.find((a) => a.accountId === accountId);
    if (assignment) return { plan, assignment };
  }
  return null;
}

/** true si la operación entra en el plan (cuenta asignada y desde la fecha de inicio). */
export function operationInPlan(op: Operation, assignment: PlanAssignment): boolean {
  if (op.cuentaId !== assignment.accountId) return false;
  const day = tradingDayKey(op.openTime);
  return !!day && day >= assignment.desde;
}

export interface PlanTradeRow {
  id: string;
  numero: number; // 1, 2, 3…
  dia: string;
  symbol: string;
  type: string;
  netPnl: number;
  perdidaBruta: number; // pérdida sin comisiones (lo que marca el stop); 0 si ganó
  r: number;
  fueraDePlan: boolean;
  dentroMuestra: boolean;
}

export interface PlanProgress {
  operaciones: PlanTradeRow[];
  total: number;
  muestra: number;
  muestraCompleta: boolean;
  extra: number; // operaciones por encima de la muestra
  ganadas: number;
  perdidas: number;
  breakeven: number;
  winRate: number;
  totalR: number;
  totalPnl: number;
  rMedio: number;
  rMedioGanadoras: number;
  rMedioPerdedoras: number;
  colchon: number;
  balas: number;
  fueraDePlan: number;
  limiteStop: number; // riesgo + margen
  perdidaMedia: number; // media de las pérdidas brutas (para compensar unas con otras)
  diasConExceso: number;
  objetivo: {
    usd: number;
    r: number;
    beneficioCuenta: number;
    restanteUsd: number;
    restanteR: number;
    pct: number;
    alcanzado: boolean;
  } | null;
  consistencia: {
    pct: number;
    max: number;
    mejorDia: number;
    ok: boolean;
    beneficioNecesario: number; // beneficio total para que el mejor día quede dentro del límite
  } | null;
  fase: PlanPhase;
  /** Fase 1: objetivo alcanzado y consistencia dentro del límite (si el plan la tiene). */
  faseSuperada: boolean;
  /** Fase 2: progreso hacia la safezone. */
  safezone: {
    nivel: number; // saldo que hay que alcanzar (25k → 26.100)
    bloqueo: number; // nivel de liquidación fijo una vez creada (25k → 25.100)
    restanteUsd: number;
    restanteR: number;
    pct: number;
    creada: boolean;
  } | null;
}

const r2 = (n: number) => Math.round(n * 100) / 100;

/** Valor en R de una operación: el R anotado, si no PnL neto ÷ riesgo de la operación o del plan. */
export function operationR(op: Operation, riesgoPlan: number): number {
  if (typeof op.rMultiple === "number") return op.rMultiple;
  const riesgo = op.plan?.riesgoUsd || riesgoPlan;
  return riesgo > 0 ? r2((op.netPnl ?? op.pnl ?? 0) / riesgo) : 0;
}

export function computePlanProgress(
  plan: TradingPlan,
  assignment: PlanAssignment,
  account: Account | undefined,
  operations: Operation[]
): PlanProgress {
  const riesgo = plan.riesgoPorOperacion;
  const planOps = operations
    .filter((op) => operationInPlan(op, assignment))
    .sort((a, b) =>
      String(a.closeTime || a.openTime).localeCompare(String(b.closeTime || b.openTime))
    );

  const filas: PlanTradeRow[] = planOps.map((op, i) => {
    const net = op.netPnl ?? op.pnl ?? 0;
    const bruto = typeof op.pnl === "number" ? op.pnl : net;
    const perdidaBruta = bruto < 0 ? r2(-bruto) : 0;
    const riesgoOp = op.plan?.riesgoUsd || riesgo;
    return {
      id: op.id,
      numero: i + 1,
      dia: tradingDayKey(op.openTime),
      symbol: op.symbol,
      type: op.type,
      netPnl: net,
      perdidaBruta,
      r: operationR(op, riesgo),
      // Fuera de plan solo si el stop (sin comisiones) supera el riesgo + el margen del plan
      fueraDePlan: perdidaBruta > riesgoOp + plan.toleranciaUsd + 1e-9,
      dentroMuestra: i < plan.muestraOperaciones,
    };
  });

  const ganadoras = filas.filter((f) => f.netPnl > 0);
  const perdedoras = filas.filter((f) => f.netPnl < 0);
  const totalR = r2(filas.reduce((s, f) => s + f.r, 0));
  const media = (xs: number[]) => (xs.length ? r2(xs.reduce((s, x) => s + x, 0) / xs.length) : 0);

  // Operaciones por día para la regla de máximo diario
  const porDia = new Map<string, number>();
  filas.forEach((f) => porDia.set(f.dia, (porDia.get(f.dia) ?? 0) + 1));
  const diasConExceso = plan.maxOpsDia
    ? [...porDia.values()].filter((n) => n > plan.maxOpsDia!).length
    : 0;

  // Balas: colchón real hasta el nivel de liquidación ÷ riesgo por operación
  const balance = account?.balance ?? 0;
  const colchon = account
    ? r2(account.distanciaDrawdown ?? balance - (account.nivelLiquidacion ?? balance))
    : 0;
  const balas = riesgo > 0 ? Math.max(0, Math.floor(colchon / riesgo + 1e-9)) : 0;

  // Objetivo: beneficio de la cuenta completa (es lo que mira la firma)
  const beneficioCuenta = account ? r2(balance - (account.balanceInicial ?? balance)) : 0;
  const fase = assignmentPhase(assignment);
  // El objetivo y la consistencia son reglas de la evaluación: en la fondeada manda la safezone
  const objetivo = fase === 1 && plan.objetivoUsd
    ? {
        usd: plan.objetivoUsd,
        r: r2(plan.objetivoUsd / riesgo),
        beneficioCuenta,
        restanteUsd: r2(Math.max(0, plan.objetivoUsd - beneficioCuenta)),
        restanteR: r2(Math.max(0, plan.objetivoUsd - beneficioCuenta) / riesgo),
        pct: Math.max(0, Math.min(100, (beneficioCuenta / plan.objetivoUsd) * 100)),
        alcanzado: beneficioCuenta >= plan.objetivoUsd,
      }
    : null;

  // Consistencia (fórmula oficial de Lucid): mayor beneficio de un día ÷ beneficio de la cuenta
  let consistencia: PlanProgress["consistencia"] = null;
  if (fase === 1 && plan.consistenciaPct) {
    const diario = new Map<string, number>();
    operations
      .filter((op) => op.cuentaId === assignment.accountId)
      .forEach((op) => {
        const d = tradingDayKey(op.closeTime || op.openTime);
        if (d) diario.set(d, (diario.get(d) ?? 0) + (op.netPnl ?? op.pnl ?? 0));
      });
    const mejorDia = r2(Math.max(0, ...diario.values()));
    const pct = beneficioCuenta > 0 ? r2((mejorDia / beneficioCuenta) * 100) : 0;
    consistencia = {
      pct,
      max: plan.consistenciaPct,
      mejorDia,
      ok: beneficioCuenta > 0 && pct <= plan.consistenciaPct,
      beneficioNecesario: r2(mejorDia / (plan.consistenciaPct / 100)),
    };
  }

  // Safezone (fase 2): saldo inicial + drawdown + 100. Al cerrar una sesión por encima,
  // el nivel de liquidación queda fijo en saldo inicial + 100 (LucidFlex y Apex).
  let safezone: PlanProgress["safezone"] = null;
  if (fase === 2 && account) {
    const inicial = account.balanceInicial ?? balance;
    const dd = account.reglas?.drawdownMax || getDefaultDrawdownMax(inicial);
    const bloqueo = getTrailingLockLevel(inicial);
    const nivel = r2(bloqueo + dd);
    const creada = balance >= nivel || (account.nivelLiquidacion ?? 0) >= bloqueo;
    const restanteUsd = creada ? 0 : r2(Math.max(0, nivel - balance));
    safezone = {
      nivel,
      bloqueo,
      restanteUsd,
      restanteR: riesgo > 0 ? r2(restanteUsd / riesgo) : 0,
      pct: creada ? 100 : Math.max(0, Math.min(100, ((balance - inicial) / (nivel - inicial)) * 100)),
      creada,
    };
  }

  const faseSuperada =
    fase === 1 && !!objetivo?.alcanzado && (consistencia === null || consistencia.ok);

  return {
    fase,
    faseSuperada,
    safezone,
    operaciones: filas,
    total: filas.length,
    muestra: plan.muestraOperaciones,
    muestraCompleta: filas.length >= plan.muestraOperaciones,
    extra: Math.max(0, filas.length - plan.muestraOperaciones),
    ganadas: ganadoras.length,
    perdidas: perdedoras.length,
    breakeven: filas.length - ganadoras.length - perdedoras.length,
    winRate: filas.length ? r2((ganadoras.length / filas.length) * 100) : 0,
    totalR,
    totalPnl: r2(filas.reduce((s, f) => s + f.netPnl, 0)),
    rMedio: media(filas.map((f) => f.r)),
    rMedioGanadoras: media(ganadoras.map((f) => f.r)),
    rMedioPerdedoras: media(perdedoras.map((f) => f.r)),
    colchon,
    balas,
    fueraDePlan: filas.filter((f) => f.fueraDePlan).length,
    limiteStop: r2(riesgo + plan.toleranciaUsd),
    perdidaMedia: media(filas.filter((f) => f.perdidaBruta > 0).map((f) => f.perdidaBruta)),
    diasConExceso,
    objetivo,
    consistencia,
  };
}

// ─── Paso de fase 1 a fase 2 ────────────────────────────────────────────────

export interface Phase2Offer {
  plan: TradingPlan;
  desde: Account; // evaluación superada
  hacia: Account; // cuenta fondeada candidata
}

/**
 * Cuentas fondeadas nuevas que pueden continuar un plan en fase 2: misma empresa y tamaño que una
 * evaluación con la fase 1 superada, activas y sin plan. Al aprobar, Lucid y Apex dan una cuenta nueva
 * (otro número), así que el paso lo confirma el usuario con un clic.
 */
export function findPhase2Offers(
  plans: TradingPlan[],
  accounts: Account[],
  operations: Operation[]
): Phase2Offer[] {
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const enPlan = new Set(plans.flatMap((p) => p.asignaciones.map((a) => a.accountId)));
  const yaContinuadas = new Set(plans.flatMap((p) => p.asignaciones.map((a) => a.vieneDe).filter(Boolean)));
  const usadas = new Set<string>();
  const offers: Phase2Offer[] = [];

  for (const plan of plans) {
    for (const a of plan.asignaciones) {
      if (assignmentPhase(a) !== 1 || yaContinuadas.has(a.accountId)) continue;
      const evalAcc = byId.get(a.accountId);
      if (!evalAcc) continue;
      if (!computePlanProgress(plan, a, evalAcc, operations).faseSuperada) continue;
      const firma = detectPropFirm(evalAcc.id, evalAcc.broker);
      const candidata = accounts.find(
        (c) =>
          c.id !== evalAcc.id &&
          c.activa !== false &&
          !enPlan.has(c.id) &&
          !usadas.has(c.id) &&
          !/-R\d+$/.test(c.id) && // cuentas archivadas por reset
          detectPropFirm(c.id, c.broker) === firma &&
          c.balanceInicial === evalAcc.balanceInicial &&
          // Otra evaluación (LFE… en Lucid, APEX… en Apex) no es la fondeada
          (c.tipo === "fondeada" || !/^(LFE|APEX)/i.test(c.id))
      );
      if (candidata) {
        usadas.add(candidata.id);
        offers.push({ plan, desde: evalAcc, hacia: candidata });
      }
    }
  }
  return offers;
}
