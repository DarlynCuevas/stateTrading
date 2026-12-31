import { createClient } from "@/lib/supabase/client";
import { Account, Operation, getAuditData as emptyAuditData, isSimulatedAccount } from "./operations";
import { accountDisplayName, brokerLabel } from "./account-rules";

export interface UserProfile {
  id: string;
  nombre: string;
  alias?: string;
  email?: string;
  avatar_url?: string;
}

/**
 * Obtiene la lista de todos los traders / usuarios del equipo registrados en Supabase.
 */
export async function getTeamMembers(): Promise<UserProfile[]> {
  try {
    const supabase = createClient();
    const { data, error } = await supabase
      .from("profiles")
      .select("id, nombre, alias, email, avatar_url")
      .order("nombre", { ascending: true });

    if (error || !data || data.length === 0) {
      return [];
    }

    return data as UserProfile[];
  } catch (err) {
    console.error("[StateTrading] Error cargando miembros del equipo:", err);
    return [];
  }
}

/**
 * Carga las cuentas y operaciones de un usuario específico desde Supabase.
 * Si hay un error devuelve datos vacíos (los datos solo viven en Supabase).
 */
export async function loadUserDataFromSupabase(userId?: string) {
  try {
    const supabase = createClient();

    // 1. Cargar Cuentas
    let accountsQuery = supabase.from("trading_accounts").select("*");
    if (userId) accountsQuery = accountsQuery.eq("user_id", userId);

    const { data: accountsData, error: accError } = await accountsQuery;

    // 2. Cargar Trades
    let tradesQuery = supabase.from("trades").select("*").order("open_time", { ascending: false });
    if (userId) tradesQuery = tradesQuery.eq("user_id", userId);

    const { data: tradesData, error: tradeError } = await tradesQuery;

    if (accError || tradeError || !accountsData || accountsData.length === 0) {
      return { accounts: [], operations: [], accountIds: [], byAccount: {}, accountMap: {} };
    }

    // Limpiar cuentas residuales de clearing de Tradovate (como D724... o "Cuenta (88)")
    const cuentasValidas = accountsData.filter(
      (a: any) => !a.id.startsWith("D724") && a.alias !== "Cuenta (88)"
    );

    if (cuentasValidas.length !== accountsData.length) {
      // Purgar de Supabase en segundo plano
      supabase.from("trading_accounts").delete().like("id", "D724%").then(() => {});
      supabase.from("trading_accounts").delete().eq("alias", "Cuenta (88)").then(() => {});
      supabase.from("trades").delete().like("account_id", "D724%").then(() => {});
    }

    // Normalizar Cuentas
    const accounts: Account[] = cuentasValidas.map((a: any) => ({
      id: a.id,
      userId: a.user_id,
      // Nombre con la empresa delante para distinguir, p. ej., "Apex · Fondeada 50k (02)" de "Lucid · Evaluación 25k (02)".
      // Las simuladas conservan su nombre de Paper tal cual ("25k", "LA COMPE"…).
      nombre: a.tipo === "simulada" ? a.alias || a.id : accountDisplayName(a.id, a.alias, a.broker),
      alias: a.tipo === "simulada" ? a.alias || a.id : accountDisplayName(a.id, a.alias, a.broker),
      broker: a.tipo === "simulada" ? "Paper Trading" : brokerLabel(a.id, a.broker),
      tipo: a.tipo || "fondeo",
      balance: Number(a.saldo_actual),
      balanceInicial: Number(a.saldo_inicial),
      nivelLiquidacion: a.nivel_liquidacion ? Number(a.nivel_liquidacion) : undefined,
      distanciaDrawdown: a.distancia_drawdown ? Number(a.distancia_drawdown) : undefined,
      pnlDia: a.pnl_dia ? Number(a.pnl_dia) : undefined,
      reglas: {
        drawdownTipo: a.drawdown_tipo,
        drawdownMax: a.drawdown_max ? Number(a.drawdown_max) : undefined,
      },
      activa: a.activa ?? true,
      estado: a.estado || (a.activa === false ? "quemada" : "activa"),
      fechaBaja: a.fecha_baja,
      motivoBaja: a.motivo_baja,
      creadaEn: a.created_at,
      tamano: a.tamano ? Number(a.tamano) : undefined,
      competicionId: a.competicion_id ?? null,
      competicionNombre: a.competicion_nombre ?? null,
      firmaObjetivo: a.firma_objetivo ?? null,
      examenInicio: a.examen_inicio ?? null,
      examenPlazoDias: a.examen_plazo_dias ? Number(a.examen_plazo_dias) : null,
      actualizadaEn: a.updated_at,
    }));

    // Normalizar Operaciones
    const operations: Operation[] = (tradesData || []).map((t: any) => ({
      id: t.id,
      cuentaId: t.account_id,
      real: t.real ?? true,
      symbol: t.symbol,
      type: t.type,
      openTime: t.open_time,
      closeTime: t.close_time,
      entryPrice: Number(t.entry_price || 0),
      exitPrice: Number(t.exit_price || 0),
      quantity: Number(t.quantity || 1),
      pnl: Number(t.pnl || 0),
      commission: Number(t.commission || 0),
      netPnl: Number(t.net_pnl || 0),
      plan: {
        sl: t.sl ? Number(t.sl) : undefined,
        tp: t.tp ? Number(t.tp) : undefined,
        valorPunto: Number(t.valor_punto || 1),
        riesgoUsd: t.riesgo_usd ? Number(t.riesgo_usd) : undefined,
      },
      rMultiple: t.r_multiple ? Number(t.r_multiple) : undefined,
      resultado: t.resultado,
      sesion: t.sesion,
      setup: t.setup,
      auditor: t.auditor,
      errores: t.errores || [],
      aciertos: t.aciertos || [],
      leccion: t.leccion,
      captura: t.captura,
    }));

    const accountIds = accounts.map((c) => c.id);
    const accountMap = accounts.reduce((acc, c) => ({ ...acc, [c.id]: c }), {} as Record<string, Account>);
    const byAccount = operations.reduce((acc, op) => {
      const key = op.cuentaId || "sin_asignar";
      if (!acc[key]) acc[key] = [];
      acc[key].push(op);
      return acc;
    }, {} as Record<string, Operation[]>);

    return { accounts, operations, accountIds, byAccount, accountMap };
  } catch (err) {
    console.error("[StateTrading] Error cargando datos desde Supabase:", err);
    return emptyAuditData();
  }
}

/**
 * Actualiza el estado de una cuenta (activa, quemada, cancelada, superada)
 */
export async function updateAccountStatus(
  accountId: string,
  userId: string,
  status: "activa" | "quemada" | "cancelada" | "superada",
  _motivo?: string
) {
  // La tabla trading_accounts solo tiene la columna "activa": quemada, cancelada y superada
  // se guardan como cuenta inactiva (activa = false).
  const supabase = createClient();
  const { error } = await supabase
    .from("trading_accounts")
    .update({ activa: status === "activa" }) // updated_at solo lo mueve el sincronizador
    .eq("id", accountId)
    .eq("user_id", userId);

  if (error) {
    console.error("[StateTrading] Error al cambiar estado de cuenta:", error);
    return { success: false, error: error.message };
  }
  return { success: true };
}

/**
 * Actualiza los campos de journaling y auditoría de un trade en Supabase
 */
export async function updateTradeJournalInSupabase(
  tradeId: string,
  userId: string,
  updates: {
    setup?: string | null;
    sesion?: string | null;
    resultado?: string | null;
    sl?: number | null;
    tp?: number | null;
    riesgoUsd?: number | null;
    rMultiple?: number | null;
    errores?: string[];
    aciertos?: string[];
    leccion?: string | null;
    captura?: string | null;
  }
) {
  const supabase = createClient();
  try {
    const payload: Record<string, any> = {};
    if (updates.setup !== undefined) payload.setup = updates.setup;
    if (updates.sesion !== undefined) payload.sesion = updates.sesion;
    if (updates.resultado !== undefined) payload.resultado = updates.resultado;
    if (updates.sl !== undefined) payload.sl = updates.sl;
    if (updates.tp !== undefined) payload.tp = updates.tp;
    if (updates.riesgoUsd !== undefined) payload.riesgo_usd = updates.riesgoUsd;
    if (updates.rMultiple !== undefined) payload.r_multiple = updates.rMultiple;
    if (updates.errores !== undefined) payload.errores = updates.errores;
    if (updates.aciertos !== undefined) payload.aciertos = updates.aciertos;
    if (updates.leccion !== undefined) payload.leccion = updates.leccion;
    if (updates.captura !== undefined) payload.captura = updates.captura;

    const { error } = await supabase
      .from("trades")
      .update(payload)
      .eq("id", tradeId)
      .eq("user_id", userId);

    if (error) {
      console.error("[StateTrading] Error al actualizar trade en Supabase:", error);
      return { success: false, error: error.message };
    }
    return { success: true };
  } catch (err: any) {
    console.error("[StateTrading] Error en updateTradeJournalInSupabase:", err);
    return { success: false, error: err.message };
  }
}


/**
 * Cuentas simuladas de TODO el equipo (para la tabla de competiciones).
 * RLS ya permite leer las cuentas de los compañeros; cada uno escribe solo las suyas.
 * Si supabase_simulador.sql aún no se ha ejecutado, devuelve vacío sin romper la app.
 */
export async function loadTeamSimulatedAccounts(): Promise<Account[]> {
  try {
    const supabase = createClient();
    const { data, error } = await supabase
      .from("trading_accounts")
      .select("*")
      .eq("tipo", "simulada");
    if (error || !data) return [];
    return data
      .map((a: any) => ({
        id: a.id,
        userId: a.user_id,
        nombre: a.alias || a.id,
        alias: a.alias || a.id,
        broker: "Paper Trading",
        tipo: "simulada",
        balance: Number(a.saldo_actual),
        balanceInicial: Number(a.saldo_inicial),
        nivelLiquidacion: a.nivel_liquidacion ? Number(a.nivel_liquidacion) : undefined,
        distanciaDrawdown: a.distancia_drawdown ? Number(a.distancia_drawdown) : undefined,
        pnlDia: a.pnl_dia ? Number(a.pnl_dia) : undefined,
        reglas: {
          drawdownTipo: a.drawdown_tipo,
          drawdownMax: a.drawdown_max ? Number(a.drawdown_max) : undefined,
        },
        activa: a.activa ?? true,
        creadaEn: a.created_at,
        tamano: a.tamano ? Number(a.tamano) : undefined,
        competicionId: a.competicion_id ?? null,
        competicionNombre: a.competicion_nombre ?? null,
        firmaObjetivo: a.firma_objetivo ?? null,
        examenInicio: a.examen_inicio ?? null,
        examenPlazoDias: a.examen_plazo_dias ? Number(a.examen_plazo_dias) : null,
        actualizadaEn: a.updated_at,
      }) as Account)
      .filter(isSimulatedAccount);
  } catch {
    return [];
  }
}

/** Configura el examen simulado de una cuenta propia (firma, tamaño, inicio y plazo). */
export async function updateSimulatedExam(
  accountId: string,
  userId: string,
  updates: {
    firmaObjetivo?: string | null;
    tamano?: number;
    examenInicio?: string | null;
    examenPlazoDias?: number | null;
  }
) {
  const supabase = createClient();
  const payload: Record<string, any> = {};
  if (updates.firmaObjetivo !== undefined) payload.firma_objetivo = updates.firmaObjetivo;
  if (updates.tamano !== undefined) payload.tamano = updates.tamano;
  if (updates.examenInicio !== undefined) payload.examen_inicio = updates.examenInicio;
  if (updates.examenPlazoDias !== undefined) payload.examen_plazo_dias = updates.examenPlazoDias;
  const { error } = await supabase
    .from("trading_accounts")
    .update(payload)
    .eq("id", accountId)
    .eq("user_id", userId)
    .eq("tipo", "simulada");
  if (error) return { success: false, error: error.message };
  return { success: true };
}

/**
 * Elimina una cuenta simulada propia y sus operaciones simuladas.
 * Los filtros garantizan que nunca toca cuentas reales ni de compañeros,
 * además de la RLS equipo-lee / dueño-escribe.
 */
export async function deleteSimulatedAccount(accountId: string, userId: string) {
  try {
    const supabase = createClient();
    const { error: tradesError } = await supabase
      .from("trades")
      .delete()
      .eq("account_id", accountId)
      .eq("user_id", userId)
      .eq("real", false);
    if (tradesError) return { success: false, error: tradesError.message };

    const { data, error } = await supabase
      .from("trading_accounts")
      .delete()
      .eq("id", accountId)
      .eq("user_id", userId)
      .eq("tipo", "simulada")
      .select("id");
    if (error) return { success: false, error: error.message };
    if (!data || data.length === 0) {
      return { success: false, error: "No se encontró esa cuenta simulada entre las tuyas." };
    }
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}
