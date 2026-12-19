import { createClient } from "@/lib/supabase/client";
import { detectPropFirm } from "./account-rules";
import type { Account } from "./operations";
import { madridParts, madridTodayKey } from "./trading-day";

export type ExpenseCategory =
  | "evaluacion"
  | "reset"
  | "activacion_pa"
  | "suscripcion"
  | "plataforma"
  | "otro";

export interface ExpenseRecord {
  id: string;
  userId: string;
  fecha: string; // YYYY-MM-DD
  empresa: string; // Apex, Topstep, TradeDay, FundedNext, etc.
  tipo: ExpenseCategory;
  cuentaId?: string;
  cuentaAlias?: string;
  monto: number; // en USD
  notas?: string;
  createdAt: string;
}

export interface PayoutRecord {
  id: string;
  userId: string;
  fecha: string; // YYYY-MM-DD
  empresa: string;
  cuentaId?: string;
  cuentaAlias?: string;
  monto: number; // en USD
  metodo?: string; // Transferencia, Wise, Cripto, Deel, etc.
  notas?: string;
  createdAt: string;
}

export interface FinanceSummary {
  totalExpenses: number;
  totalPayouts: number;
  netProfit: number;
  roiPercentage: number;
  recoveryRatio: number; // payouts / expenses
  byFirm: Record<
    string,
    {
      empresa: string;
      expenses: number;
      payouts: number;
      netProfit: number;
      roi: number;
      expensesCount: number;
      payoutsCount: number;
    }
  >;
  byCategory: Record<
    ExpenseCategory,
    {
      categoria: ExpenseCategory;
      label: string;
      total: number;
      count: number;
    }
  >;
}

export const CATEGORY_LABELS: Record<ExpenseCategory, string> = {
  evaluacion: "Prueba / Evaluación",
  reset: "Reset de Cuenta",
  activacion_pa: "Cuota Activación / PA",
  suscripcion: "Suscripción Mensual",
  plataforma: "Software / Plataforma",
  otro: "Otro Gasto",
};

export const POPULAR_FIRMS = [
  "Apex Trader Funding",
  "Lucid Trading",
  "Topstep",
  "TradeDay",
  "FundedNext",
  "MyFundedFutures",
  "Uprofit",
  "TakeProfit Trader",
  "Bulenox",
  "Fast Track Trading",
  "Otra",
];

// ─── ALMACENAMIENTO ─────────────────────────────────────────────────
// Los gastos viven en Supabase. El navegador solo guarda los registros PENDIENTES de subir
// (los de antes de existir las tablas, o los creados sin conexión); se suben al abrir Gastos.

type Kind = "expenses" | "payouts";
type RecordOf<K extends Kind> = K extends "expenses" ? ExpenseRecord : PayoutRecord;

const TABLES: Record<Kind, string> = {
  expenses: "finance_expenses",
  payouts: "finance_payouts",
};

const pendingKey = (kind: Kind, userId: string) => `statetrading_${kind}_${userId}`;
const backupKey = (kind: Kind, userId: string) => `statetrading_${kind}_backup_${userId}`;

function readLocal<K extends Kind>(key: string): RecordOf<K>[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(key) || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function toRow(kind: Kind, r: ExpenseRecord | PayoutRecord, userId: string): Record<string, unknown> {
  return {
    id: r.id,
    user_id: userId,
    fecha: r.fecha,
    empresa: r.empresa || "Sin Empresa",
    cuenta_id: r.cuentaId || null,
    cuenta_alias: r.cuentaAlias || null,
    monto: Number(r.monto) || 0,
    notas: r.notas || null,
    created_at: r.createdAt || new Date().toISOString(),
    ...(kind === "expenses"
      ? { tipo: (r as ExpenseRecord).tipo }
      : { metodo: (r as PayoutRecord).metodo || null }),
  };
}

function fromRow<K extends Kind>(row: Record<string, unknown>): RecordOf<K> {
  return {
    id: row.id,
    userId: row.user_id,
    fecha: row.fecha,
    empresa: row.empresa,
    tipo: row.tipo ?? undefined,
    metodo: row.metodo ?? undefined,
    cuentaId: row.cuenta_id ?? undefined,
    cuentaAlias: row.cuenta_alias ?? undefined,
    monto: Number(row.monto) || 0,
    notas: row.notas ?? undefined,
    createdAt: row.created_at,
  } as unknown as RecordOf<K>;
}

/** Sube los pendientes. Solo salen de "pendientes" (a una copia de seguridad) si Supabase confirma. */
async function uploadPending(kind: Kind, userId: string): Promise<void> {
  const pending = readLocal(pendingKey(kind, userId));
  if (pending.length === 0) return;

  const { error } = await createClient()
    .from(TABLES[kind])
    .upsert(pending.map((r) => toRow(kind, r, userId)), { onConflict: "id", ignoreDuplicates: true });
  if (error) {
    console.error(`[StateTrading] No se pudieron subir los pendientes (${kind}):`, error);
    return;
  }

  const uploaded = new Set(pending.map((r) => r.id));
  const backup = readLocal(backupKey(kind, userId)).filter((r) => !uploaded.has(r.id));
  localStorage.setItem(backupKey(kind, userId), JSON.stringify([...backup, ...pending]));
  // Se relee por si se añadió algo mientras se subía
  const rest = readLocal(pendingKey(kind, userId)).filter((r) => !uploaded.has(r.id));
  localStorage.setItem(pendingKey(kind, userId), JSON.stringify(rest));
}

async function loadKind<K extends Kind>(kind: K, userId: string, own: boolean) {
  if (own) await uploadPending(kind, userId);
  const { data, error } = await createClient()
    .from(TABLES[kind])
    .select("*")
    .eq("user_id", userId)
    .order("fecha", { ascending: false });
  if (error) console.error(`[StateTrading] No se pudieron cargar (${kind}):`, error);

  const remote = (data || []).map((row) => fromRow<K>(row));
  const remoteIds = new Set(remote.map((r) => r.id));
  const pending = own
    ? readLocal<K>(pendingKey(kind, userId)).filter((r) => !remoteIds.has(r.id))
    : [];
  return { records: [...pending, ...remote], pending: pending.length, failed: Boolean(error) };
}

export interface UserFinances {
  expenses: ExpenseRecord[];
  payouts: PayoutRecord[];
  /** Registros que solo están en este navegador */
  pending: number;
  /** No se ha podido leer la base de datos */
  failed: boolean;
}

/** own = false al consultar a otro trader: no se toca nada del navegador. */
export async function fetchUserFinances(userId: string, own: boolean): Promise<UserFinances> {
  const [exp, pay] = await Promise.all([
    loadKind("expenses", userId, own),
    loadKind("payouts", userId, own),
  ]);
  return {
    expenses: exp.records,
    payouts: pay.records,
    pending: exp.pending + pay.pending,
    failed: exp.failed || pay.failed,
  };
}

async function saveRecord<K extends Kind>(
  kind: K,
  record: Omit<RecordOf<K>, "id" | "createdAt"> & { userId: string }
): Promise<{ record: RecordOf<K>; uploaded: boolean }> {
  const full = {
    ...record,
    id: `${kind === "expenses" ? "exp" : "pay"}_${crypto.randomUUID()}`,
    createdAt: new Date().toISOString(),
  } as unknown as RecordOf<K>;

  const { error } = await createClient().from(TABLES[kind]).insert(toRow(kind, full, record.userId));
  if (error) {
    console.error(`[StateTrading] Guardado pendiente de subir (${kind}):`, error);
    const key = pendingKey(kind, record.userId);
    localStorage.setItem(key, JSON.stringify([full, ...readLocal<K>(key)]));
  }
  return { record: full, uploaded: !error };
}

/** Modifica un gasto. Devuelve null si no se ha podido guardar. */
export async function updateExpenseRecord(record: ExpenseRecord): Promise<ExpenseRecord | null> {
  const key = pendingKey("expenses", record.userId);
  const pending = readLocal<"expenses">(key);
  if (pending.some((r) => r.id === record.id)) {
    localStorage.setItem(key, JSON.stringify(pending.map((r) => (r.id === record.id ? record : r))));
    return record;
  }
  const { data, error } = await createClient()
    .from(TABLES.expenses)
    .update(toRow("expenses", record, record.userId))
    .eq("id", record.id)
    .eq("user_id", record.userId)
    .select("id");
  if (error || !data?.length) {
    console.error("[StateTrading] No se pudo modificar el gasto:", error);
    return null;
  }
  return record;
}

/** Devuelve false si no se ha podido borrar. */
async function deleteRecord(kind: Kind, userId: string, id: string): Promise<boolean> {
  const key = pendingKey(kind, userId);
  const pending = readLocal(key);
  const { error } = await createClient().from(TABLES[kind]).delete().eq("id", id).eq("user_id", userId);
  const isPending = pending.some((r) => r.id === id);
  if (error && !isPending) {
    console.error(`[StateTrading] No se pudo borrar (${kind}):`, error);
    return false;
  }
  if (isPending) localStorage.setItem(key, JSON.stringify(pending.filter((r) => r.id !== id)));
  return true;
}

export const saveExpenseRecord = (r: Omit<ExpenseRecord, "id" | "createdAt">) => saveRecord("expenses", r);
export const savePayoutRecord = (r: Omit<PayoutRecord, "id" | "createdAt">) => saveRecord("payouts", r);
export const deleteExpenseRecord = (userId: string, id: string) => deleteRecord("expenses", userId, id);
export const deletePayoutRecord = (userId: string, id: string) => deleteRecord("payouts", userId, id);

// ─── CUENTAS SIN GASTO ───────────────────────────────────────────────

/** Compra o reset de una cuenta que existe pero no tiene gasto apuntado. No se guarda hasta ponerle precio. */
export interface PendingExpense {
  cuentaId: string;
  cuentaAlias: string;
  empresa: string;
  tipo: ExpenseCategory;
  fecha: string; // YYYY-MM-DD, orientativa: cuándo la vio el sincronizador por primera vez
}

const FIRM_NAMES: Record<string, string> = { Apex: "Apex Trader Funding", Lucid: "Lucid Trading" };

/**
 * Cuentas sin gasto de compra. Al resetear una cuenta, la anterior se archiva como "<id>-R<n>" y la
 * viva conserva el id: cada una es un pago distinto (la primera, la compra; las siguientes, resets).
 */
export function findPendingExpenses(accounts: Account[], expenses: ExpenseRecord[]): PendingExpense[] {
  const families = new Map<string, { account: Account; n: number }[]>();
  for (const account of accounts) {
    const match = account.id.match(/^(.+)-R(\d+)$/);
    const base = match ? match[1] : account.id;
    const family = families.get(base) ?? [];
    family.push({ account, n: match ? Number(match[2]) : Infinity });
    families.set(base, family);
  }

  // Una cuota de plataforma no es el precio de la cuenta
  const purchases = expenses.filter((e) => e.cuentaId && e.tipo !== "plataforma");
  const pending: PendingExpense[] = [];

  for (const [base, family] of families) {
    family.sort((a, b) => a.n - b.n);
    const paid = family.map(
      ({ account }) => account.id !== base && purchases.some((e) => e.cuentaId === account.id)
    );
    // Los gastos del id vivo pueden ser de antes de un reset: los "reset" cubren la más reciente
    // y el resto la más antigua.
    for (const e of purchases.filter((x) => x.cuentaId === base)) {
      const i = e.tipo === "reset" ? paid.lastIndexOf(false) : paid.indexOf(false);
      if (i >= 0) paid[i] = true;
    }

    const live = family.find(({ account }) => account.id === base)?.account;
    family.forEach(({ account }, i) => {
      if (paid[i]) return;
      // La copia archivada se crea el día del reset, que es cuando empieza la siguiente
      const started = i === 0 ? live?.creadaEn ?? account.creadaEn : family[i - 1].account.creadaEn;
      const firm = detectPropFirm(account.id, account.broker);
      pending.push({
        cuentaId: account.id,
        cuentaAlias: account.alias || account.nombre || account.id,
        empresa: firm ? FIRM_NAMES[firm] : "Otra",
        tipo: i > 0 ? "reset" : account.tipo === "fondeada" ? "activacion_pa" : "evaluacion",
        fecha: madridParts(started)?.dateKey ?? madridTodayKey(),
      });
    });
  }
  return pending.sort((a, b) => b.fecha.localeCompare(a.fecha));
}

// ─── CÁLCULOS ESTADÍSTICOS Y MÉTRICAS DE RENTABILIDAD ────────────────

export function calculateFinanceSummary(
  expenses: ExpenseRecord[],
  payouts: PayoutRecord[]
): FinanceSummary {
  const totalExpenses = expenses.reduce((acc, curr) => acc + (Number(curr.monto) || 0), 0);
  const totalPayouts = payouts.reduce((acc, curr) => acc + (Number(curr.monto) || 0), 0);
  const netProfit = totalPayouts - totalExpenses;
  const roiPercentage =
    totalExpenses > 0 ? ((totalPayouts - totalExpenses) / totalExpenses) * 100 : totalPayouts > 0 ? 100 : 0;
  const recoveryRatio = totalExpenses > 0 ? totalPayouts / totalExpenses : totalPayouts > 0 ? 999 : 0;

  // Desglose por Empresa
  const byFirm: FinanceSummary["byFirm"] = {};

  const allFirms = Array.from(
    new Set([...expenses.map((e) => e.empresa || "Sin Empresa"), ...payouts.map((p) => p.empresa || "Sin Empresa")])
  );

  allFirms.forEach((firm) => {
    const firmExpenses = expenses
      .filter((e) => (e.empresa || "Sin Empresa") === firm)
      .reduce((sum, e) => sum + (Number(e.monto) || 0), 0);
    const firmExpensesCount = expenses.filter((e) => (e.empresa || "Sin Empresa") === firm).length;

    const firmPayouts = payouts
      .filter((p) => (p.empresa || "Sin Empresa") === firm)
      .reduce((sum, p) => sum + (Number(p.monto) || 0), 0);
    const firmPayoutsCount = payouts.filter((p) => (p.empresa || "Sin Empresa") === firm).length;

    const firmNet = firmPayouts - firmExpenses;
    const firmRoi =
      firmExpenses > 0 ? ((firmPayouts - firmExpenses) / firmExpenses) * 100 : firmPayouts > 0 ? 100 : 0;

    byFirm[firm] = {
      empresa: firm,
      expenses: firmExpenses,
      payouts: firmPayouts,
      netProfit: firmNet,
      roi: firmRoi,
      expensesCount: firmExpensesCount,
      payoutsCount: firmPayoutsCount,
    };
  });

  // Desglose por Categoría de Gasto
  const categories: ExpenseCategory[] = [
    "evaluacion",
    "reset",
    "activacion_pa",
    "suscripcion",
    "plataforma",
    "otro",
  ];

  const byCategory: FinanceSummary["byCategory"] = {} as any;

  categories.forEach((cat) => {
    const matching = expenses.filter((e) => e.tipo === cat);
    const total = matching.reduce((sum, e) => sum + (Number(e.monto) || 0), 0);
    byCategory[cat] = {
      categoria: cat,
      label: CATEGORY_LABELS[cat] || cat,
      total,
      count: matching.length,
    };
  });

  return {
    totalExpenses,
    totalPayouts,
    netProfit,
    roiPercentage,
    recoveryRatio,
    byFirm,
    byCategory,
  };
}
