import { createClient } from "@/lib/supabase/client";
import type { ExpenseRecord, PayoutRecord } from "./expenses";
import { isAccountBurned, type Account } from "./operations";

/** Un examen es un gasto de tipo "evaluacion" o "reset" (otro intento pagado). Sin estado guardado = en curso. */
export type ExamStatus = "en_curso" | "aprobado" | "quemado" | "fondeada" | "fondeada_quemada";
export type ExamStatusMap = Record<string, ExamStatus>; // id del gasto → estado

export const EXAM_STATUS_LABELS: Record<ExamStatus, string> = {
  en_curso: "En curso",
  aprobado: "Aprobado, sin fondear",
  quemado: "Examen quemado",
  fondeada: "Fondeada activa",
  fondeada_quemada: "Fondeada quemada",
};

export const isExam = (e: ExpenseRecord) => e.tipo === "evaluacion" || e.tipo === "reset";
export const isCollected = (p: PayoutRecord) => p.estado !== "en_proceso";

export interface ExamStatuses {
  statuses: ExamStatusMap;
  /** missing = falta ejecutar supabase_fondeo.sql */
  state: "ok" | "missing" | "failed";
}

export async function fetchExamStatuses(userId: string): Promise<ExamStatuses> {
  const { data, error } = await createClient()
    .from("finance_exams")
    .select("expense_id, estado")
    .eq("user_id", userId);
  if (error) {
    const missing = error.code === "PGRST205" || error.code === "42P01";
    if (!missing) console.error("[StateTrading] No se pudo cargar el estado de los exámenes:", error);
    return { statuses: {}, state: missing ? "missing" : "failed" };
  }
  return {
    statuses: Object.fromEntries((data || []).map((r) => [r.expense_id, r.estado as ExamStatus])),
    state: "ok",
  };
}

/** Devuelve false si no se ha podido guardar. */
export async function saveExamStatus(userId: string, expenseId: string, estado: ExamStatus): Promise<boolean> {
  const { error } = await createClient()
    .from("finance_exams")
    .upsert(
      { user_id: userId, expense_id: expenseId, estado, updated_at: new Date().toISOString() },
      { onConflict: "user_id,expense_id" }
    );
  if (error) console.error("[StateTrading] No se pudo guardar el estado del examen:", error);
  return !error;
}

/** Lo que apunta la cuenta vinculada cuando el examen sigue "en curso". Solo es una sugerencia. */
export function suggestExamStatus(expense: ExpenseRecord, accounts: Account[]): ExamStatus | null {
  const account = expense.cuentaId ? accounts.find((a) => a.id === expense.cuentaId) : undefined;
  if (!account) return null;
  if (account.estado === "superada") return "aprobado";
  if (account.estado === "cancelada" || !isAccountBurned(account)) return null;
  return account.tipo === "fondeada" ? "fondeada_quemada" : "quemado";
}

export interface FundingStats {
  comprados: number;
  resets: number;
  enCurso: number;
  aprobados: number;
  quemados: number;
  /** Aprobados sobre los terminados; null si aún no ha terminado ninguno */
  pctAprobacion: number | null;
  fondeadas: number;
  fondeadasActivas: number;
  fondeadasQuemadas: number;
  /** Cuentas distintas que han cobrado (los retiros sin cuenta vinculada cuentan como una por empresa) */
  conRetiro: number;
  gastado: number;
  cobrado: number;
  enProceso: number;
  neto: number;
  porRecuperar: number;
  /** Gasto en cuentas (sin plataforma ni otros) por cada cuenta fondeada */
  costePorFondeada: number | null;
}

const firmOf = (r: { empresa: string }) => r.empresa || "Sin Empresa";
const sum = (records: { monto: number }[]) => records.reduce((t, r) => t + (Number(r.monto) || 0), 0);

export function calculateFundingStats(
  expenses: ExpenseRecord[],
  payouts: PayoutRecord[],
  statuses: ExamStatusMap
): FundingStats {
  const exams = expenses.filter(isExam);
  const count = (s: ExamStatus) => exams.filter((e) => (statuses[e.id] ?? "en_curso") === s).length;

  const fondeadasActivas = count("fondeada");
  const fondeadasQuemadas = count("fondeada_quemada");
  const fondeadas = fondeadasActivas + fondeadasQuemadas;
  const aprobados = count("aprobado") + fondeadas;
  const quemados = count("quemado");
  const terminados = aprobados + quemados;

  const collected = payouts.filter(isCollected);
  const paidAccounts = new Set(collected.filter((p) => p.cuentaId).map((p) => p.cuentaId));
  const linkedFirms = new Set(collected.filter((p) => p.cuentaId).map(firmOf));
  const unlinkedFirms = new Set(collected.map(firmOf).filter((f) => !linkedFirms.has(f)));

  const gastado = sum(expenses);
  const cobrado = sum(collected);
  const enCuentas = sum(expenses.filter((e) => e.tipo !== "plataforma" && e.tipo !== "otro"));

  return {
    comprados: exams.length,
    resets: exams.filter((e) => e.tipo === "reset").length,
    enCurso: count("en_curso"),
    aprobados,
    quemados,
    pctAprobacion: terminados > 0 ? (aprobados / terminados) * 100 : null,
    fondeadas,
    fondeadasActivas,
    fondeadasQuemadas,
    conRetiro: paidAccounts.size + unlinkedFirms.size,
    gastado,
    cobrado,
    enProceso: sum(payouts.filter((p) => !isCollected(p))),
    neto: cobrado - gastado,
    porRecuperar: Math.max(0, gastado - cobrado),
    costePorFondeada: fondeadas > 0 ? enCuentas / fondeadas : null,
  };
}

/** Las mismas cifras, empresa por empresa; primero donde más se ha gastado. */
export function calculateFundingByFirm(
  expenses: ExpenseRecord[],
  payouts: PayoutRecord[],
  statuses: ExamStatusMap
): { empresa: string; stats: FundingStats }[] {
  const firms = new Set([...expenses, ...payouts].map(firmOf));
  return [...firms]
    .map((empresa) => ({
      empresa,
      stats: calculateFundingStats(
        expenses.filter((e) => firmOf(e) === empresa),
        payouts.filter((p) => firmOf(p) === empresa),
        statuses
      ),
    }))
    .sort((a, b) => b.stats.gastado - a.stats.gastado);
}

/**
 * Dinero puesto del bolsillo: lo máximo que los gastos han llegado a superar a los retiros ya cobrados.
 * El resto del gasto es reinversión. El mismo día cuentan antes los gastos, para no quedarse corto.
 */
export function calculateOutOfPocket(expenses: ExpenseRecord[], payouts: PayoutRecord[]): number {
  const moves = [
    ...expenses.map((e) => ({ fecha: e.fecha, delta: -(Number(e.monto) || 0) })),
    ...payouts.filter(isCollected).map((p) => ({ fecha: p.fecha, delta: Number(p.monto) || 0 })),
  ].sort((a, b) => a.fecha.localeCompare(b.fecha) || a.delta - b.delta);

  let balance = 0;
  let lowest = 0;
  for (const m of moves) {
    balance += m.delta;
    lowest = Math.min(lowest, balance);
  }
  return Math.abs(lowest);
}
