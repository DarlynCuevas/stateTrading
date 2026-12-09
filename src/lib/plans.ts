import { createClient } from "@/lib/supabase/client";
import type { Account, Operation } from "./operations";
import { tradingDayKey } from "./trading-day";

// ─── Tipos ──────────────────────────────────────────────────────────────────

export interface PlanAssignment {
  accountId: string;
  desde: string; // día de trading AAAA-MM-DD desde el que cuenta el plan
}

export interface TradingPlan {
  id: string;
  userId: string;
  nombre: string;
  riesgoPorOperacion: number; // 1 R en USD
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
  muestraOperaciones: 10,
  objetivoUsd: 1250,
  consistenciaPct: 40,
  maxOpsDia: null,
  setup: "Da Vinci",
  reglas: "Sin entradas en la apertura de NY (15:15–15:45 Madrid) ni ±15 min alrededor de noticias de EE. UU.",
};

/** Una pérdida cuenta como "fuera de plan" si supera el riesgo en más de este margen (comisiones, slippage). */
export const OUT_OF_PLAN_TOLERANCE = 0.1;

// ─── Supabase ───────────────────────────────────────────────────────────────

/* eslint-disable @typescript-eslint/no-explicit-any */
function fromRow(r: any): TradingPlan {
  return {
    id: r.id,
    userId: r.user_id,
    nombre: r.nombre,
    riesgoPorOperacion: Number(r.riesgo_por_operacion) || 100,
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
  const { error } = await supabase.from("trading_plans").upsert({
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
    updated_at: new Date().toISOString(),
  });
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
    const riesgoOp = op.plan?.riesgoUsd || riesgo;
    return {
      id: op.id,
      numero: i + 1,
      dia: tradingDayKey(op.openTime),
      symbol: op.symbol,
      type: op.type,
      netPnl: net,
      r: operationR(op, riesgo),
      fueraDePlan: net < 0 && -net > riesgoOp * (1 + OUT_OF_PLAN_TOLERANCE),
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
  const objetivo = plan.objetivoUsd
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
  if (plan.consistenciaPct) {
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

  return {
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
    diasConExceso,
    objetivo,
    consistencia,
  };
}
