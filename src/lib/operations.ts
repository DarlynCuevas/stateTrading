import { getDefaultDrawdownMax } from './account-rules';

// ─── Tipos ──────────────────────────────────────────────────────────────────

export interface AccountRule {
  drawdownTipo?: string;
  drawdownMax?: number;
  objetivoBeneficio?: number | null;
  contratosMax?: number | null;
  reglaConsistenciaPct?: number | null;
}

export interface Account {
  id: string;
  nombre: string;
  alias?: string;
  usuarioEmail?: string;  // Email del trader propietario en Supabase
  broker: string;
  tipo: string;
  balance: number;        // Saldo actual
  balanceInicial: number; // Saldo inicial
  nivelLiquidacion?: number;
  distanciaDrawdown?: number;
  pnlDia?: number;
  reglas?: AccountRule;
  activa?: boolean;
  estado?: "activa" | "quemada" | "cancelada" | "superada";
  fechaBaja?: string;
  motivoBaja?: string;
  fechaCompra?: string; // YYYY-MM-DD o ISO string de compra de la evaluación
  creadaEn?: string; // Primera vez que el sincronizador vio la cuenta (ISO)
  diasValidez?: number; // Días para pasar la prueba antes de renovación (defecto 30)
  // ─── Simulador (Paper Trading) ───
  userId?: string; // Dueño de la cuenta (para la tabla de competiciones del equipo)
  tamano?: number; // Tamaño de examen fijado por el dueño (25k, 50k…)
  competicionId?: string | null; // Id interno de la competición de TradingView
  competicionNombre?: string | null;
  firmaObjetivo?: string | null; // "Apex" | "Lucid" en exámenes simulados
  examenInicio?: string | null; // YYYY-MM-DD
  examenPlazoDias?: number | null;
  actualizadaEn?: string; // Última sincronización (updated_at)
}

/** Cuenta simulada de Paper Trading: vive en el Simulador, fuera de las estadísticas reales. */
export function isSimulatedAccount(a: Account): boolean {
  return a.tipo === "simulada";
}

export interface OperationPlan {
  sl?: number | null;
  tp?: number | null;
  valorPunto?: number;
  riesgoUsd?: number | null;
}

export interface Operation {
  id: string;
  cuentaId: string | null;
  real: boolean;
  symbol: string;
  type: string;
  openTime: string;
  closeTime?: string | null;
  entryPrice?: number | null;
  exitPrice?: number | null;
  quantity?: number | null;
  pnl?: number | null;
  commission?: number | null;
  netPnl?: number | null;
  plan?: OperationPlan;
  rMultiple?: number | null;
  resultado?: string | null;
  sesion?: string | null;
  setup?: string | null;
  auditor?: string | null;
  errores?: string[];
  aciertos?: string[];
  leccion?: string | null;
  captura?: string | null;
  pendiente?: string | null;
}

/**
 * Determina si una cuenta de trading está quemada, cancelada o ha violado los límites de drawdown.
 */
export function isAccountBurned(a: Account): boolean {
  if (a.activa === false || a.estado === "quemada" || a.estado === "cancelada") {
    return true;
  }
  // Auto-detectar si el saldo o colchón de drawdown ha perforado el límite de liquidación
  if (a.distanciaDrawdown != null && a.distanciaDrawdown <= 0) {
    return true;
  }
  if (a.nivelLiquidacion != null && a.balance != null && a.balance > 0 && a.balance <= a.nivelLiquidacion) {
    return true;
  }
  // Si la pérdida acumulada alcanza el drawdown máximo (configurado o el de su tamaño: 25k → 1000, 50k → 2000)
  if (a.balanceInicial != null && a.balance != null && a.balance > 0) {
    const drawdownMax = a.reglas?.drawdownMax ?? getDefaultDrawdownMax(a.balanceInicial);
    if (a.balanceInicial - a.balance >= drawdownMax) {
      return true;
    }
  }
  return false;
}

export interface AuditData {
  accounts: Account[];
  operations: Operation[];
  accountIds: string[];
  byAccount: Record<string, Operation[]>;
  accountMap: Record<string, Account>;
}

/**
 * Estructura vacía de datos. Los datos reales viven solo en Supabase: el JSON local
 * (data/trading-state.json) ya no se incluye en la web para no publicar cuentas ni emails.
 */
export function getAuditData(): AuditData {
  return { accounts: [], operations: [], accountIds: [], byAccount: {}, accountMap: {} };
}
