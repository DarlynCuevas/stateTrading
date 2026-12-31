import { NextResponse } from "next/server";
import { createClient as createServerClient } from "@/lib/supabase/server";
import { createClient as createSupabaseClient } from "@supabase/supabase-js";
import { extractTradingViewDesktopData } from "@/lib/tradingview/desktop-reader";
import { pairExecutions, computeInitialRisk, getPointValue, type RawExecution, type EntryStop } from "@/lib/execution-pairing";
import {
  getDefaultDrawdownMax,
  inferAccountSize,
  brokerLabel,
  getTrailingLockLevel,
  isTrailingDrawdown,
} from "@/lib/account-rules";
import { tradingDayKey, currentTradingDayKey } from "@/lib/trading-day";

export async function POST(req: Request) {
  try {
    // 1. Autenticación: vía Bearer token (desde script local) o vía cookie de sesión (desde la web)
    const authHeader = req.headers.get("authorization");
    let user = null;
    let supabase: any = null;

    if (authHeader && authHeader.startsWith("Bearer ")) {
      const token = authHeader.replace("Bearer ", "").trim();
      supabase = createSupabaseClient(
        process.env.NEXT_PUBLIC_SUPABASE_URL!,
        process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
        {
          global: {
            headers: {
              Authorization: `Bearer ${token}`,
            },
          },
        }
      );
      const { data: { user: u } } = await supabase.auth.getUser();
      user = u;
    } else {
      supabase = await createServerClient();
      const { data: { user: u } } = await supabase.auth.getUser();
      user = u;
    }

    if (!user) {
      return NextResponse.json({ error: "No autorizado. Inicia sesión primero." }, { status: 401 });
    }

    // 2. Extraer datos: si vienen en el body (desde script de escritorio) se usan directamente;
    // si no, se intenta extraer del TradingView local del servidor.
    let body: any = null;
    let tvData: any = null;
    try {
      body = await req.json();
      if (body) {
        tvData = body;
      }
    } catch {
      // Sin body JSON
    }

    if (!tvData) {
      tvData = await extractTradingViewDesktopData();
    }

    // Limpiar cuentas residuales generadas por ID de clearing de Tradovate (como D724... / Cuenta 88)
    await supabase.from("trades").delete().eq("user_id", user.id).like("account_id", "D724%");
    await supabase.from("trading_accounts").delete().eq("user_id", user.id).like("id", "D724%");
    await supabase.from("trading_accounts").delete().eq("user_id", user.id).eq("alias", "Cuenta (88)");

    // Soportar sincronización de múltiples cuentas simultáneas o de una cuenta individual
    const accountsList = Array.isArray(body?.accounts)
      ? body.accounts
      : (Array.isArray(tvData?.accounts) ? tvData.accounts : [tvData]);

    let totalGuardadas = 0;
    let totalAbiertas = 0;
    const cuentasProcesadas: string[] = [];
    const resets: string[] = [];
    let agenteAntiguo = false;

    for (const accData of accountsList) {
      if (!accData) continue;
      let accountId = accData.accountId || accData.accountName || accData.account || accData.id;
      if (!accountId) continue;
      accountId = String(accountId).trim();

      // Ignorar identificadores residuales de clearing de Tradovate y nombres genéricos
      // (versiones antiguas del sincronizador creaban una cuenta "APEX" al no encontrar el nombre)
      if (accountId === "APEX") {
        agenteAntiguo = true;
        continue;
      }
      if (accountId.startsWith("D724") || accountId === "Cuenta (88)") {
        continue;
      }

      const balanceRecibido = Number(accData.balance) > 0 ? Number(accData.balance) : 0;

      // Cuenta simulada (Paper Trading): el agente la marca y su id lleva prefijo PAPER-
      // para no chocar con ids de broker real. Nunca se reclasifica a evaluacion/fondeada.
      const esSimulada =
        accData.simulada === true || String(accountId).startsWith("PAPER-");
      if (esSimulada && !String(accountId).startsWith("PAPER-")) {
        accountId = `PAPER-${accountId}`;
      }

      // Cuenta existente: se conservan su tamaño, alias y nivel de liquidación
      let { data: existingAcc } = await supabase
        .from("trading_accounts")
        .select("*")
        .eq("id", accountId)
        .eq("user_id", user.id)
        .maybeSingle();

      const esFondeada = !esSimulada && (/^PA/i.test(accountId) || existingAcc?.tipo === "fondeada");
      const saldoInicial = esSimulada && Number(accData.initialBalance) > 0
        ? Number(accData.initialBalance)
        : existingAcc?.saldo_inicial != null
          ? Number(existingAcc.saldo_inicial)
          : inferAccountSize(balanceRecibido);
      const saldoActual = balanceRecibido || Number(existingAcc?.saldo_actual) || saldoInicial;

      // Operaciones: el sincronizador nuevo envía ejecuciones crudas y se emparejan aquí;
      // las versiones antiguas envían "trades" ya emparejados.
      const traeEjecuciones = Array.isArray(accData.executions);
      let trades: any[] = [];
      if (traeEjecuciones) {
        const paired = pairExecutions(accData.executions as RawExecution[], `TV-${accountId}`);
        trades = paired.trades;
        totalAbiertas += paired.open.length;
      } else if (Array.isArray(accData.trades)) {
        trades = accData.trades;
      }

      // PnL cerrado de la sesión en curso (00:00–23:00 Madrid). El broker da todas las ejecuciones
      // de la sesión, así que con el sincronizador nuevo este número es completo.
      const hoy = currentTradingDayKey();
      const pnlHoy = traeEjecuciones
        ? Number(
            trades
              .filter((t) => tradingDayKey(t.closeTime || t.openTime) === hoy)
              .reduce((sum, t) => sum + (Number(t.netPnl) || 0), 0)
              .toFixed(2)
          )
        : null;

      // Reset de la cuenta en la prop firm (Lucid conserva el mismo id): la sesión arranca exactamente
      // en el saldo inicial cuando el último saldo guardado era otro. La cuenta anterior y sus
      // operaciones se archivan como "<id>-R<n>" (inactiva) y la cuenta viva empieza de cero.
      let tradesArchivados = new Set<string>();
      if (
        !esSimulada &&
        existingAcc &&
        pnlHoy !== null &&
        balanceRecibido > 0 &&
        Math.abs(balanceRecibido - pnlHoy - saldoInicial) < 0.5 &&
        Math.abs(Number(existingAcc.saldo_actual) - saldoInicial) >= 1 &&
        (tradingDayKey(existingAcc.updated_at) !== hoy ||
          existingAcc.activa === false ||
          Number(existingAcc.saldo_actual) <= Number(existingAcc.nivel_liquidacion))
      ) {
        const archivo = await archiveResetAccount(supabase, user.id, existingAcc);
        if (archivo.error) {
          return NextResponse.json(
            { error: `No se pudo archivar el reset de ${accountId}: ${archivo.error}` },
            { status: 500 }
          );
        }
        resets.push(`${existingAcc.alias || accountId} → archivada como ${archivo.id}`);
        existingAcc = { ...existingAcc, nivel_liquidacion: null, activa: true };
      }
      // Operaciones ya archivadas por un reset anterior: no se vuelven a pasar a la cuenta viva
      if (trades.length > 0) {
        const { data: archivadas } = await supabase
          .from("trades")
          .select("id")
          .eq("user_id", user.id)
          .like("account_id", `${accountId}-R%`);
        tradesArchivados = new Set((archivadas || []).map((r: any) => r.id));
        trades = trades.filter((t) => !tradesArchivados.has(t.id));
      }

      // Drawdown según el tamaño: 25k → 1000, 50k → 2000.
      // En simuladas manda el tamaño de examen guardado (tamano) si el dueño lo cambió.
      const tamanoExamen =
        esSimulada && Number(existingAcc?.tamano) > 0 ? Number(existingAcc.tamano) : saldoInicial;
      const maxDd = getDefaultDrawdownMax(tamanoExamen);
      // El nivel guardado se respeta si es más alto, pero nunca queda por debajo de inicial − drawdown
      // (corrige cuentas creadas con la regla antigua de 1500)
      let nivelLiq = Math.max(
        saldoInicial - maxDd,
        existingAcc?.nivel_liquidacion != null ? Number(existingAcc.nivel_liquidacion) : -Infinity
      );
      // Trailing EOD: saldo de cierre de la sesión anterior = saldo actual − PnL cerrado de hoy.
      // El nivel sube a (cierre − drawdown) si es mayor, nunca baja y se detiene en el tope.
      // Durante la sesión no se mueve, porque el cierre anterior no cambia al operar hoy.
      const drawdownTipo = existingAcc?.drawdown_tipo || "trailing_eod";
      if (isTrailingDrawdown(drawdownTipo) && pnlHoy !== null && balanceRecibido > 0) {
        const cierreAnterior = saldoActual - pnlHoy;
        const objetivo = Math.min(cierreAnterior - maxDd, getTrailingLockLevel(saldoInicial));
        nivelLiq = Math.max(nivelLiq, Number(objetivo.toFixed(2)));
      }
      const distanciaDd = Number((saldoActual - nivelLiq).toFixed(2));

      const ultimosDos = accountId.slice(-2);
      const tamanoK = `${Math.round(saldoInicial / 1000)}k`;
      const alias = esSimulada
        ? String(accData.name || existingAcc?.alias || accountId)
        : esFondeada ? `Fondeada ${tamanoK} (${ultimosDos})` : `Evaluación ${tamanoK} (${ultimosDos})`;

      // Cuenta quemada si perfora el nivel de liquidación o pierde el drawdown máximo.
      // La simulada no se desactiva sola: la tarjeta del Simulador muestra el estado.
      const drawdownBreached = distanciaDd <= 0 || (saldoInicial - saldoActual) >= maxDd;
      const isActiva = esSimulada
        ? existingAcc?.activa !== false
        : existingAcc?.activa === false ? false : !drawdownBreached;

      const { error: accErr } = await supabase.from("trading_accounts").upsert({
        id: accountId,
        user_id: user.id,
        // En simuladas el alias sigue al nombre de Paper; en reales se conserva el guardado
        alias: esSimulada ? alias : existingAcc?.alias || alias,
        // Se recalcula siempre desde el id: corrige las cuentas Lucid guardadas con el "Apex" por defecto
        broker: esSimulada ? "Paper Trading" : brokerLabel(accountId, existingAcc?.broker),
        tipo: esSimulada ? "simulada" : esFondeada ? "fondeada" : "evaluacion",
        tamano: esSimulada ? tamanoExamen : saldoInicial,
        // Columnas del Simulador: solo se escriben en simuladas para que las cuentas
        // reales sigan sincronizando aunque aún no se haya ejecutado supabase_simulador.sql.
        // firma_objetivo/examen_* los fija el dueño en la web: el sync no los toca.
        ...(esSimulada
          ? {
              competicion_id: accData.competicionId || null,
              competicion_nombre: accData.competicionNombre || null,
            }
          : {}),
        saldo_inicial: saldoInicial,
        saldo_actual: saldoActual,
        nivel_liquidacion: nivelLiq,
        distancia_drawdown: distanciaDd,
        drawdown_tipo: drawdownTipo,
        ...(pnlHoy !== null ? { pnl_dia: pnlHoy } : {}),
        drawdown_max: maxDd,
        activa: isActiva,
        updated_at: new Date().toISOString(),
      });

      if (accErr) {
        console.error(`[Error upserting account ${accountId}]:`, accErr);
        return NextResponse.json(
          { error: `No se pudo guardar la cuenta ${accountId}: ${accErr.message}` },
          { status: 500 }
        );
      }

      // 3. Guardar las operaciones
      if (trades.length > 0) {
        const rows = trades.map((t) => ({
          id: t.id,
          account_id: accountId,
          user_id: user.id,
          real: !esSimulada,
          symbol: t.symbol,
          type: t.type,
          open_time: t.openTime,
          close_time: t.closeTime,
          entry_price: t.entryPrice,
          exit_price: t.exitPrice,
          quantity: t.quantity,
          pnl: t.pnl,
          commission: t.commission,
          net_pnl: t.netPnl,
          valor_punto: Number(t.pointValue) > 0 ? Number(t.pointValue) : getPointValue(t.symbol),
          resultado: t.resultado,
        }));
        // Upsert en bloque: solo toca columnas del broker, nunca el journaling (setup, errores, lección…)
        const { error: tErr } = await supabase.from("trades").upsert(rows, { onConflict: "id,user_id" });
        if (tErr) {
          console.error(`[Trade upsert error ${accountId}]:`, tErr);
          return NextResponse.json(
            { error: `No se pudieron guardar las operaciones de ${accountId}: ${tErr.message}` },
            { status: 500 }
          );
        }
        totalGuardadas += rows.length;

        // Stop inicial y riesgo real: solo se escriben una vez, nunca se pisa lo ya guardado
        const riesgos = computeInitialRisk(trades, Array.isArray(accData.entries) ? (accData.entries as EntryStop[]) : []);
        for (const [id, r] of riesgos) {
          const { error: rErr } = await supabase
            .from("trades")
            .update({ sl: r.sl, riesgo_usd: r.riesgoUsd })
            .eq("id", id)
            .eq("user_id", user.id)
            .is("riesgo_usd", null);
          if (rErr) console.error(`[Riesgo inicial ${id}]:`, rErr);
        }
      }

      cuentasProcesadas.push(
        `${existingAcc?.alias || alias}: $${saldoActual.toLocaleString("es-ES")} · ${trades.length} operaciones`
      );
    }

    if (agenteAntiguo && cuentasProcesadas.length === 0) {
      return NextResponse.json(
        {
          error:
            "Tu sincronizador es una versión antigua y no identifica la cuenta. " +
            "Ciérralo y vuelve a abrir el lanzador (Sincronizar-Trading): se actualiza solo.",
        },
        { status: 426 }
      );
    }

    return NextResponse.json({
      success: true,
      message: `Sincronización correcta: ${totalGuardadas} operaciones en ${cuentasProcesadas.length} cuentas` +
        (totalAbiertas > 0 ? ` (${totalAbiertas} posición abierta, se guardará al cerrarse)` : "") + "." +
        (resets.length > 0 ? ` Reset detectado: ${resets.join("; ")}.` : ""),
      ordersCount: totalGuardadas,
      cuentas: cuentasProcesadas,
      resets,
    });
  } catch (err: any) {
    console.error("[TV Desktop Sync Error]:", err);
    return NextResponse.json(
      { error: err.message || "Error al sincronizar con TradingView Desktop" },
      { status: 500 }
    );
  }
}

/**
 * Archiva una cuenta reseteada: copia la fila como "<id>-R<n>" (inactiva) y le pasa sus operaciones.
 * No se puede renombrar el id (las operaciones lo referencian sin ON UPDATE CASCADE), así que se
 * crea la copia, se mueven las operaciones y la fila original queda libre para la cuenta nueva.
 */
async function archiveResetAccount(
  supabase: any,
  userId: string,
  acc: any
): Promise<{ id?: string; error?: string }> {
  const { data: previos } = await supabase
    .from("trading_accounts")
    .select("id")
    .eq("user_id", userId)
    .like("id", `${acc.id}-R%`);
  const n = (previos || []).length + 1;
  const archivoId = `${acc.id}-R${n}`;

  const { created_at: _c, ...resto } = acc;
  const { error: insErr } = await supabase.from("trading_accounts").insert({
    ...resto,
    id: archivoId,
    alias: `${acc.alias || acc.id} · antes del reset ${n}`,
    activa: false,
    updated_at: new Date().toISOString(),
  });
  if (insErr) return { error: insErr.message };

  const { error: movErr } = await supabase
    .from("trades")
    .update({ account_id: archivoId })
    .eq("user_id", userId)
    .eq("account_id", acc.id);
  if (movErr) return { error: movErr.message };

  return { id: archivoId };
}
