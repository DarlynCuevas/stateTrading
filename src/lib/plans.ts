import { createClient } from "@/lib/supabase/client";
import { isAccountBurned, type Account, type Operation } from "./operations";
import { currentTradingDayKey, tradingDayKey } from "./trading-day";
import { LUCID_25K_EVAL, detectPropFirm, getDefaultDrawdownMax, getTrailingLockLevel } from "./account-rules";

// ─── Tipos ──────────────────────────────────────────────────────────────────

/**
 * Fases del plan:
 *  1 = evaluación: objetivo de la prueba + consistencia.
 *  2 = cuenta fondeada: crear la safezone (saldo inicial + drawdown + 100; 25k → 26.100 $),
 *      el punto en el que el drawdown trailing se bloquea en saldo inicial + 100.
 */
export type PlanPhase = 1 | 2;

/** Cómo acaba un intento (una cuenta en una fase). */
export type AttemptResult = "en_curso" | "pasada" | "quemada";

export interface PlanAssignment {
  accountId: string;
  desde: string; // día de trading AAAA-MM-DD desde el que cuenta el plan
  fase?: PlanPhase; // sin valor = 1 (asignaciones anteriores a las fases)
  vieneDe?: string; // fase 2: cuenta de evaluación de la que viene
  /** Resultado marcado a mano; sin valor = se detecta solo (objetivo/safezone, cuenta quemada o reseteada). */
  resultado?: AttemptResult;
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
  objetivoUsd: LUCID_25K_EVAL.objetivoUsd,
  consistenciaPct: LUCID_25K_EVAL.consistenciaPct,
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
  riesgoUsd: number | null; // riesgo real según el stop inicial; null si no se conoce
  balas: number; // 0,5 = medio disparo, 1 = entero
  dentroMuestra: boolean;
  bloque: number; // 1 = las primeras N balas, 2 = la siguiente tanda…
  cierre: string; // instante de cierre (o apertura) para ordenar entre cuentas
}

/** Resumen de un bloque de N balas (N = muestra del plan; dos medios disparos gastan una). */
export interface PlanBlock {
  numero: number;
  desdeOp: number;
  hastaOp: number;
  operaciones: number;
  balas: number; // gastadas en el bloque
  completo: boolean;
  ganadas: number;
  perdidas: number;
  winRate: number;
  totalR: number;
  totalPnl: number;
}

export interface PlanProgress {
  operaciones: PlanTradeRow[];
  total: number;
  muestra: number; // tamaño de cada bloque
  muestraCompleta: boolean; // al menos un bloque completo
  bloques: PlanBlock[];
  bloqueActual: number; // bloque en el que cae la próxima operación
  enBloque: number; // balas ya gastadas del bloque actual (0 = sin empezar)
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
    usd: number; // objetivo efectivo: el del plan o el subido por la consistencia (mejor día ÷ %)
    base: number; // objetivo del plan
    subidoPorConsistencia: boolean;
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
    maxDiaSinSubir: number; // lo máximo que se puede ganar en un día sin que suba el objetivo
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

/**
 * Balas que gasta un disparo según su riesgo inicial: hasta la mitad del riesgo del plan, media;
 * hasta el riesgo del plan (+ margen), una; por encima, lo que corresponda en medias balas.
 * Sin stop conocido cuenta como entero.
 */
export function shotBullets(riesgoUsd: number | null | undefined, plan: Pick<TradingPlan, "riesgoPorOperacion" | "toleranciaUsd">): number {
  const total = plan.riesgoPorOperacion;
  if (!riesgoUsd || !(total > 0)) return 1;
  if (riesgoUsd <= total / 2 + 1e-9) return 0.5;
  if (riesgoUsd <= total + plan.toleranciaUsd + 1e-9) return 1;
  return Math.ceil((riesgoUsd / total) * 2 - 1e-9) / 2;
}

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

  // Un bloque se cierra al gastar N balas; el disparo siguiente empieza otro
  const muestra = Math.max(1, plan.muestraOperaciones);
  let bloque = 1;
  let gastadas = 0;
  const filas: PlanTradeRow[] = planOps.map((op, i) => {
    const net = op.netPnl ?? op.pnl ?? 0;
    const bruto = typeof op.pnl === "number" ? op.pnl : net;
    const perdidaBruta = bruto < 0 ? r2(-bruto) : 0;
    const riesgoReal = op.plan?.riesgoUsd || null;
    const riesgoOp = riesgoReal ?? riesgo;
    const balasOp = shotBullets(riesgoReal, plan);
    if (gastadas >= muestra - 1e-9) {
      bloque++;
      gastadas = 0;
    }
    gastadas += balasOp;
    return {
      id: op.id,
      numero: i + 1,
      dia: tradingDayKey(op.openTime),
      symbol: op.symbol,
      type: op.type,
      netPnl: net,
      perdidaBruta,
      r: operationR(op, riesgo),
      // Fuera de plan: arriesgó más de una bala, o perdió más que su stop inicial (stop alejado). Con el margen del plan
      fueraDePlan:
        riesgoOp > riesgo + plan.toleranciaUsd + 1e-9 || perdidaBruta > riesgoOp + plan.toleranciaUsd + 1e-9,
      riesgoUsd: riesgoReal,
      balas: balasOp,
      dentroMuestra: bloque === 1,
      bloque,
      cierre: String(op.closeTime || op.openTime || ""),
    };
  });
  const bloques = summarizeBlocks(filas, plan.muestraOperaciones);
  const ultimo = bloques[bloques.length - 1];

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
      // Como Lucid: el mejor día se compara con el 40 % del objetivo (o del beneficio, si ya es mayor)
      ok: beneficioCuenta > 0 && mejorDia <= (plan.consistenciaPct / 100) * Math.max(beneficioCuenta, plan.objetivoUsd ?? 0) + 1e-9,
      beneficioNecesario: r2(mejorDia / (plan.consistenciaPct / 100)),
      maxDiaSinSubir: 0,
    };
  }

  // Objetivo de la evaluación (fase 1). Lucid lo sube a mejor día ÷ consistencia si ese día
  // supera el límite (p. ej. mejor día 680 $ con 40 % → objetivo 1.700 $ en vez de 1.250 $).
  // En la fondeada manda la safezone.
  let objetivo: PlanProgress["objetivo"] = null;
  if (fase === 1 && plan.objetivoUsd) {
    const base = plan.objetivoUsd;
    const usdObj = r2(Math.max(base, consistencia?.beneficioNecesario ?? 0));
    const restante = r2(Math.max(0, usdObj - beneficioCuenta));
    objetivo = {
      usd: usdObj,
      base,
      subidoPorConsistencia: usdObj > base + 1e-9,
      r: r2(usdObj / riesgo),
      beneficioCuenta,
      restanteUsd: restante,
      restanteR: r2(restante / riesgo),
      pct: Math.max(0, Math.min(100, (beneficioCuenta / usdObj) * 100)),
      alcanzado: beneficioCuenta >= usdObj,
    };
    if (consistencia) consistencia.maxDiaSinSubir = r2((consistencia.max / 100) * usdObj);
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
    muestraCompleta: !!bloques[0]?.completo,
    bloques,
    bloqueActual: !ultimo ? 1 : ultimo.completo ? ultimo.numero + 1 : ultimo.numero,
    enBloque: !ultimo || ultimo.completo ? 0 : ultimo.balas,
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

// ─── Bloques ────────────────────────────────────────────────────────────────

/** Resume los bloques ya asignados en `filas`. La cuenta no se para en el primero. */
export function summarizeBlocks(filas: PlanTradeRow[], muestra: number): PlanBlock[] {
  const n = Math.max(1, muestra);
  const bloques: PlanBlock[] = [];
  for (let numero = 1; ; numero++) {
    const tramo = filas.filter((f) => f.bloque === numero);
    if (!tramo.length) break;
    const ganadas = tramo.filter((f) => f.netPnl > 0).length;
    const balas = r2(tramo.reduce((s, f) => s + f.balas, 0));
    bloques.push({
      numero,
      desdeOp: tramo[0].numero,
      hastaOp: tramo[tramo.length - 1].numero,
      operaciones: tramo.length,
      balas,
      completo: balas >= n - 1e-9,
      ganadas,
      perdidas: tramo.filter((f) => f.netPnl < 0).length,
      winRate: r2((ganadas / tramo.length) * 100),
      totalR: r2(tramo.reduce((s, f) => s + f.r, 0)),
      totalPnl: r2(tramo.reduce((s, f) => s + f.netPnl, 0)),
    });
  }
  return bloques;
}

// ─── Intentos (cada cuenta en cada fase) ────────────────────────────────────

export interface PlanAttempt {
  key: string;
  plan: TradingPlan;
  assignment: PlanAssignment; // con el id real del intento (los resets archivados son "<id>-R<n>")
  account: Account | undefined;
  progress: PlanProgress;
  fase: PlanPhase;
  resultado: AttemptResult;
  manual: boolean; // resultado marcado a mano
  reset: number | null; // n del archivo "<id>-R<n>", null para la cuenta viva
  inicio: string; // AAAA-MM-DD
  fin: string | null; // día en que pasó o se quemó; null si sigue en curso
  disparos: number; // operaciones hasta pasar/quemar (en curso: las hechas)
  diasSesion: number; // días de sesión con operaciones
  diasNaturales: number; // días de calendario de inicio a fin (o hoy)
  totalR: number;
  totalPnl: number;
  winRate: number;
}

function daysBetween(a: string, b: string): number {
  const ms = Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`);
  return Number.isFinite(ms) ? Math.round(ms / 86400000) : 0;
}

/** Primer día del plan en el que el saldo al cierre de la sesión llega a `nivel` (safezone). */
function dayReaching(nivel: number, account: Account, operations: Operation[], dias: string[]): string | null {
  const porDia = new Map<string, number>();
  operations
    .filter((op) => op.cuentaId === account.id)
    .forEach((op) => {
      const d = tradingDayKey(op.closeTime || op.openTime);
      if (d) porDia.set(d, (porDia.get(d) ?? 0) + (op.netPnl ?? op.pnl ?? 0));
    });
  for (const dia of [...new Set(dias)].sort()) {
    // Saldo al cierre de `dia` = saldo actual − lo ganado en los días posteriores
    let despues = 0;
    porDia.forEach((v, d) => {
      if (d > dia) despues += v;
    });
    if (account.balance - despues >= nivel - 1e-9) return dia;
  }
  return null;
}

function buildAttempt(
  plan: TradingPlan,
  assignment: PlanAssignment,
  account: Account | undefined,
  operations: Operation[],
  inicio: string,
  reset: number | null
): PlanAttempt {
  const progress = computePlanProgress(plan, assignment, account, operations);
  const fase = assignmentPhase(assignment);

  let auto: AttemptResult = "en_curso";
  if (fase === 1 && progress.faseSuperada) auto = "pasada";
  else if (fase === 2 && progress.safezone?.creada) auto = "pasada";
  else if (reset !== null || (account && isAccountBurned(account))) auto = "quemada";
  const manual = reset === null && !!assignment.resultado;
  const resultado = manual ? assignment.resultado! : auto;

  // En fase 2 la cuenta sigue operando tras la safezone: el intento acaba el día en que se creó
  let filas = progress.operaciones;
  if (resultado === "pasada" && fase === 2 && account && progress.safezone) {
    const dia = dayReaching(progress.safezone.nivel, account, operations, filas.map((f) => f.dia));
    if (dia) filas = filas.filter((f) => f.dia <= dia);
  }

  const fin = resultado === "en_curso" ? null : filas.length ? filas[filas.length - 1].dia : inicio;
  const ganadas = filas.filter((f) => f.netPnl > 0).length;
  return {
    key: `${plan.id}-${assignment.accountId}`,
    plan,
    assignment,
    account,
    progress,
    fase,
    resultado,
    manual,
    reset,
    inicio,
    fin,
    disparos: filas.length,
    diasSesion: new Set(filas.map((f) => f.dia)).size,
    diasNaturales: Math.max(1, daysBetween(inicio, fin ?? currentTradingDayKey()) + 1),
    totalR: r2(filas.reduce((s, f) => s + f.r, 0)),
    totalPnl: r2(filas.reduce((s, f) => s + f.netPnl, 0)),
    winRate: filas.length ? r2((ganadas / filas.length) * 100) : 0,
  };
}

/**
 * Todos los intentos de los planes: cada cuenta asignada y, antes de ella, sus resets archivados
 * ("<id>-R1", "<id>-R2"…), que cuentan como intentos quemados de la misma fase.
 */
export function listAttempts(plans: TradingPlan[], accounts: Account[], operations: Operation[]): PlanAttempt[] {
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const out: PlanAttempt[] = [];
  for (const plan of plans) {
    for (const a of plan.asignaciones) {
      const archivos = accounts
        .map((acc) => {
          const m = acc.id.startsWith(`${a.accountId}-R`) ? /^(\d+)$/.exec(acc.id.slice(a.accountId.length + 2)) : null;
          return m ? { acc, n: Number(m[1]) } : null;
        })
        .filter((x): x is { acc: Account; n: number } => !!x)
        .sort((x, y) => x.n - y.n);

      let inicio = a.desde;
      for (const { acc, n } of archivos) {
        const intento = buildAttempt(plan, { ...a, accountId: acc.id, resultado: undefined }, acc, operations, inicio, n);
        if (intento.progress.total === 0) continue; // reset de antes de empezar el plan
        out.push(intento);
        // El intento siguiente empieza tras la última operación del reseteado
        inicio = intento.progress.operaciones[intento.progress.operaciones.length - 1].dia;
      }

      const viva = byId.get(a.accountId);
      if (viva) out.push(buildAttempt(plan, a, viva, operations, inicio, null));
    }
  }
  return out;
}

// ─── Estadísticas globales ──────────────────────────────────────────────────

export interface RangeStat {
  media: number;
  min: number;
  max: number;
}

export interface PhaseStats {
  intentos: number;
  pasadas: number;
  quemadas: number;
  enCurso: number;
  tasaPaso: number | null; // % de pasadas sobre los intentos terminados
  disparos: RangeStat | null; // de los intentos pasados
  diasSesion: RangeStat | null;
  diasNaturales: RangeStat | null;
}

export interface Projection {
  r: number; // R que hay que ganar
  disparos: number;
  dias: number; // días de sesión al ritmo actual
}

/** Resultados de un tamaño de disparo. */
export interface ShotSizeStat {
  disparos: number;
  winRate: number;
  esperanzaR: number;
  totalPnl: number;
}

export interface PlanStats {
  medios: ShotSizeStat;
  enteros: ShotSizeStat;
  sinStop: number; // disparos sin stop inicial registrado (no entran en medios ni enteros)
  disparos: number;
  ganadas: number;
  perdidas: number;
  breakeven: number;
  winRate: number;
  esperanzaR: number; // R medio por disparo
  esperanzaUsd: number;
  rMedioGanadoras: number;
  rMedioPerdedoras: number;
  totalR: number;
  totalPnl: number;
  profitFactor: number | null;
  rachaGanadora: number;
  rachaPerdedora: number;
  diasOperados: number;
  disparosPorDia: number;
  fase1: PhaseStats;
  fase2: PhaseStats;
  proyeccion: { fase1: Projection | null; fase2: Projection | null };
}

function rangeOf(xs: number[]): RangeStat | null {
  if (!xs.length) return null;
  return {
    media: r2(xs.reduce((s, x) => s + x, 0) / xs.length),
    min: Math.min(...xs),
    max: Math.max(...xs),
  };
}

function phaseStats(intentos: PlanAttempt[]): PhaseStats {
  const pasadas = intentos.filter((i) => i.resultado === "pasada");
  const quemadas = intentos.filter((i) => i.resultado === "quemada").length;
  const terminados = pasadas.length + quemadas;
  return {
    intentos: intentos.length,
    pasadas: pasadas.length,
    quemadas,
    enCurso: intentos.length - terminados,
    tasaPaso: terminados ? r2((pasadas.length / terminados) * 100) : null,
    disparos: rangeOf(pasadas.map((i) => i.disparos)),
    diasSesion: rangeOf(pasadas.map((i) => i.diasSesion)),
    diasNaturales: rangeOf(pasadas.map((i) => i.diasNaturales)),
  };
}

export function computePlanStats(attempts: PlanAttempt[]): PlanStats {
  const filas = attempts.flatMap((a) => a.progress.operaciones).sort((x, y) => x.cierre.localeCompare(y.cierre));
  const ganadoras = filas.filter((f) => f.netPnl > 0);
  const perdedoras = filas.filter((f) => f.netPnl < 0);
  const media = (xs: number[]) => (xs.length ? r2(xs.reduce((s, x) => s + x, 0) / xs.length) : 0);
  const sumaGanada = ganadoras.reduce((s, f) => s + f.netPnl, 0);
  const sumaPerdida = -perdedoras.reduce((s, f) => s + f.netPnl, 0);

  let rachaG = 0, rachaP = 0, g = 0, p = 0;
  for (const f of filas) {
    g = f.netPnl > 0 ? g + 1 : 0;
    p = f.netPnl < 0 ? p + 1 : 0;
    rachaG = Math.max(rachaG, g);
    rachaP = Math.max(rachaP, p);
  }

  const diasOperados = new Set(filas.map((f) => f.dia)).size;
  const disparosPorDia = diasOperados ? r2(filas.length / diasOperados) : 0;
  const esperanzaR = media(filas.map((f) => f.r));

  const porTamano = (fs: PlanTradeRow[]): ShotSizeStat => ({
    disparos: fs.length,
    winRate: fs.length ? r2((fs.filter((f) => f.netPnl > 0).length / fs.length) * 100) : 0,
    esperanzaR: media(fs.map((f) => f.r)),
    totalPnl: r2(fs.reduce((s, f) => s + f.netPnl, 0)),
  });

  // Proyección con el plan que más operaciones tiene (su riesgo y su objetivo)
  const porPlan = new Map<string, { plan: TradingPlan; n: number; account?: Account }>();
  attempts.forEach((a) => {
    const e = porPlan.get(a.plan.id) ?? { plan: a.plan, n: 0, account: a.account };
    e.n += a.progress.total;
    porPlan.set(a.plan.id, e);
  });
  const ref = [...porPlan.values()].sort((x, y) => y.n - x.n)[0];
  // El objetivo se mide en R del plan: se proyecta con dólares, porque 1 R de un medio disparo vale menos
  const esperanzaUsd = media(filas.map((f) => f.netPnl));
  const proyectar = (r: number): Projection | null => {
    const porDisparo = ref ? esperanzaUsd / ref.plan.riesgoPorOperacion : 0;
    if (!(r > 0) || !(porDisparo > 0)) return null;
    const disparos = Math.ceil(r / porDisparo);
    return { r: r2(r), disparos, dias: disparosPorDia > 0 ? Math.ceil(disparos / disparosPorDia) : 0 };
  };
  let proyeccion: PlanStats["proyeccion"] = { fase1: null, fase2: null };
  if (ref && ref.plan.riesgoPorOperacion > 0) {
    const riesgo = ref.plan.riesgoPorOperacion;
    const inicial = ref.account?.balanceInicial || 25000;
    const dd = ref.account?.reglas?.drawdownMax || getDefaultDrawdownMax(inicial);
    proyeccion = {
      fase1: ref.plan.objetivoUsd ? proyectar(ref.plan.objetivoUsd / riesgo) : null,
      fase2: proyectar((getTrailingLockLevel(inicial) - inicial + dd) / riesgo),
    };
  }

  return {
    disparos: filas.length,
    ganadas: ganadoras.length,
    perdidas: perdedoras.length,
    breakeven: filas.length - ganadoras.length - perdedoras.length,
    winRate: filas.length ? r2((ganadoras.length / filas.length) * 100) : 0,
    esperanzaR,
    esperanzaUsd,
    medios: porTamano(filas.filter((f) => f.riesgoUsd !== null && f.balas === 0.5)),
    enteros: porTamano(filas.filter((f) => f.riesgoUsd !== null && f.balas >= 1)),
    sinStop: filas.filter((f) => f.riesgoUsd === null).length,
    rMedioGanadoras: media(ganadoras.map((f) => f.r)),
    rMedioPerdedoras: media(perdedoras.map((f) => f.r)),
    totalR: r2(filas.reduce((s, f) => s + f.r, 0)),
    totalPnl: r2(filas.reduce((s, f) => s + f.netPnl, 0)),
    profitFactor: sumaPerdida > 0 ? r2(sumaGanada / sumaPerdida) : null,
    rachaGanadora: rachaG,
    rachaPerdedora: rachaP,
    diasOperados,
    disparosPorDia,
    fase1: phaseStats(attempts.filter((a) => a.fase === 1)),
    fase2: phaseStats(attempts.filter((a) => a.fase === 2)),
    proyeccion,
  };
}
