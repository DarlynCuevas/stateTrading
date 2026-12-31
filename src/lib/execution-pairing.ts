/**
 * Reconstruye operaciones completas a partir de ejecuciones (fills) del broker.
 *
 * Una operación empieza cuando la posición de un símbolo sale de 0 y termina cuando vuelve a 0.
 * Así se cuentan bien las entradas escalonadas (añadir contratos), los cierres parciales y los
 * giros (pasar de largo a corto con una sola orden, que cierra una operación y abre otra).
 *
 * El resultado bruto de una operación que vuelve a plano es exacto sea cual sea el orden de
 * emparejamiento: dirección × (Σ precio·qty de salida − Σ precio·qty de entrada) × valor del punto.
 */

export interface RawExecution {
  id: string;
  symbol: string; // p. ej. "MGCG7", "MNQZ6"
  side: "buy" | "sell";
  qty: number;
  price: number;
  time: number; // epoch en milisegundos
  commission?: number | null; // comisión real del broker para esta ejecución, si la da
  pointValue?: number | null; // valor del punto que da el broker (Paper Trading), si lo da
}

export interface PairedTrade {
  id: string;
  symbol: string;
  type: "COMPRA" | "VENTA";
  openTime: string; // ISO
  closeTime: string; // ISO
  entryPrice: number; // media ponderada de las entradas
  exitPrice: number; // media ponderada de las salidas
  quantity: number; // contratos totales abiertos en la operación
  maxPosition: number; // tamaño máximo de la posición
  pnl: number; // bruto
  commission: number;
  netPnl: number;
  resultado: "TP" | "SL" | "BE";
  fills: number;
  pointValue: number; // valor del punto usado (el del broker si lo dio, si no el de la raíz)
}

export interface OpenPosition {
  symbol: string;
  type: "COMPRA" | "VENTA";
  quantity: number;
  avgPrice: number;
  openTime: string;
}

/** Valor de un punto completo por contrato (USD). Se busca por la raíz del símbolo. */
const POINT_VALUES: Record<string, number> = {
  MNQ: 2,
  NQ: 20,
  MES: 5,
  ES: 50,
  MYM: 0.5,
  YM: 5,
  M2K: 5,
  RTY: 50,
  MGC: 10,
  GC: 100,
  SIL: 1000,
  SI: 5000,
  MCL: 100,
  CL: 1000,
  M6E: 12500,
  "6E": 125000,
};
// Las raíces largas primero para que "MNQ" no se confunda con "NQ" ni "MGC" con "GC".
const ROOTS = Object.keys(POINT_VALUES).sort((a, b) => b.length - a.length);

/**
 * Comisión por contrato y lado cuando el broker no la envía.
 * MGC y MNQ: las reales de Lucid/Tradovate (cuadradas con los informes de diciembre 2026).
 */
const COMMISSION_PER_SIDE: Record<string, number> = {
  MGC: 0.8,
  MNQ: 0.5,
};
export const FALLBACK_COMMISSION_PER_SIDE = 1.04;

export function getCommissionPerSide(symbol: string): number {
  const s = cleanSymbol(symbol);
  const root = Object.keys(COMMISSION_PER_SIDE)
    .sort((a, b) => b.length - a.length)
    .find((r) => s.startsWith(r));
  return root ? COMMISSION_PER_SIDE[root] : FALLBACK_COMMISSION_PER_SIDE;
}

function cleanSymbol(symbol: string): string {
  // "COMEX_MINI:MGCG2027" → "MGCG2027"
  const s = String(symbol || "").toUpperCase();
  return s.includes(":") ? s.split(":").pop()! : s;
}

export function getPointValue(symbol: string): number {
  const s = cleanSymbol(symbol);
  const root = ROOTS.find((r) => s.startsWith(r));
  return root ? POINT_VALUES[root] : 1;
}

/** Raíz del símbolo para mostrar/guardar: "COMEX_MINI:MGCG2027" → "MGC", "MNQZ6" → "MNQ". */
export function symbolRoot(symbol: string): string {
  const s = cleanSymbol(symbol);
  return ROOTS.find((r) => s.startsWith(r)) ?? s;
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

interface Building {
  dir: 1 | -1;
  firstId: string;
  openTime: number;
  closeTime: number;
  entryQty: number;
  entryNotional: number;
  exitQty: number;
  exitNotional: number;
  position: number; // tamaño absoluto actual
  maxPosition: number;
  brokerCommission: number;
  commissionKnown: boolean;
  fills: number;
  brokerPointValue: number | null;
}

/**
 * @param idPrefix  prefijo del id de las operaciones (p. ej. "TV-LFE02596457790002"); el id final
 *                  es `${idPrefix}-${id de la primera ejecución}`, estable entre sincronizaciones.
 */
export function pairExecutions(
  executions: RawExecution[],
  idPrefix: string
): { trades: PairedTrade[]; open: OpenPosition[] } {
  // Quitar duplicados por id y ordenar cronológicamente
  const unique = new Map<string, RawExecution>();
  for (const e of executions) {
    if (!e || !e.id || !(e.qty > 0) || !(e.price > 0) || !e.symbol) continue;
    unique.set(String(e.id), e);
  }
  const sorted = [...unique.values()].sort(
    (a, b) => a.time - b.time || String(a.id).localeCompare(String(b.id), undefined, { numeric: true })
  );

  const bySymbol = new Map<string, RawExecution[]>();
  for (const e of sorted) {
    const sym = cleanSymbol(e.symbol);
    if (!bySymbol.has(sym)) bySymbol.set(sym, []);
    bySymbol.get(sym)!.push(e);
  }

  const trades: PairedTrade[] = [];
  const open: OpenPosition[] = [];

  for (const [symbol, fills] of bySymbol) {
    const pointValue = getPointValue(symbol);
    let cur: Building | null = null;

    const start = (e: RawExecution, dir: 1 | -1, qty: number, commission: number | null): Building => ({
      dir,
      firstId: String(e.id),
      openTime: e.time,
      closeTime: e.time,
      entryQty: qty,
      entryNotional: e.price * qty,
      exitQty: 0,
      exitNotional: 0,
      position: qty,
      maxPosition: qty,
      brokerCommission: commission ?? 0,
      commissionKnown: commission !== null,
      fills: 1,
      brokerPointValue:
        e.pointValue != null && Number(e.pointValue) > 0 ? Number(e.pointValue) : null,
    });

    const finish = (b: Building) => {
      const pv = b.brokerPointValue ?? pointValue;
      const gross = b.dir * (b.exitNotional - b.entryNotional) * pv;
      const commission = b.commissionKnown
        ? b.brokerCommission
        : getCommissionPerSide(symbol) * (b.entryQty + b.exitQty);
      const net = round2(gross - commission);
      trades.push({
        id: `${idPrefix}-${b.firstId}`,
        // Solo Paper trae pointValue del broker: ahí el símbolo se guarda por raíz (MGC).
        // Las cuentas reales conservan el símbolo de contrato de siempre (MGCG7…).
        symbol: b.brokerPointValue != null ? symbolRoot(symbol) : symbol,
        type: b.dir === 1 ? "COMPRA" : "VENTA",
        openTime: new Date(b.openTime).toISOString(),
        closeTime: new Date(b.closeTime).toISOString(),
        entryPrice: round6(b.entryNotional / b.entryQty),
        exitPrice: round6(b.exitNotional / b.exitQty),
        quantity: b.entryQty,
        maxPosition: b.maxPosition,
        pnl: round2(gross),
        commission: round2(commission),
        netPnl: net,
        resultado: net > 0 ? "TP" : net < 0 ? "SL" : "BE",
        fills: b.fills,
        pointValue: pv,
      });
    };

    for (const e of fills) {
      const dir: 1 | -1 = e.side === "buy" ? 1 : -1;
      const totalComm =
        e.commission === null || e.commission === undefined || isNaN(Number(e.commission))
          ? null
          : Math.abs(Number(e.commission));

      if (!cur) {
        cur = start(e, dir, e.qty, totalComm);
        continue;
      }

      if (dir === cur.dir) {
        // Añadir a la posición
        cur.entryQty += e.qty;
        cur.entryNotional += e.price * e.qty;
        cur.position += e.qty;
        cur.maxPosition = Math.max(cur.maxPosition, cur.position);
        cur.closeTime = e.time;
        cur.fills++;
        if (totalComm === null) cur.commissionKnown = false;
        else cur.brokerCommission += totalComm;
        continue;
      }

      // Reducir / cerrar (y quizá girar)
      const closing = Math.min(e.qty, cur.position);
      const remainder = e.qty - closing;
      const share = (q: number) => (totalComm === null ? null : (totalComm * q) / e.qty);

      cur.exitQty += closing;
      cur.exitNotional += e.price * closing;
      cur.position -= closing;
      cur.closeTime = e.time;
      cur.fills++;
      const closingComm = share(closing);
      if (closingComm === null) cur.commissionKnown = false;
      else cur.brokerCommission += closingComm;

      if (cur.position <= 1e-9) {
        finish(cur);
        cur = remainder > 1e-9 ? start(e, dir, remainder, share(remainder)) : null;
      }
    }

    if (cur) {
      open.push({
        symbol,
        type: cur.dir === 1 ? "COMPRA" : "VENTA",
        quantity: cur.position,
        avgPrice: round6(cur.entryNotional / cur.entryQty),
        openTime: new Date(cur.openTime).toISOString(),
      });
    }
  }

  trades.sort((a, b) => a.openTime.localeCompare(b.openTime));
  return { trades, open };
}

/** Entrada con su stop inicial, tal como la vio el sincronizador al ejecutarse. */
export interface EntryStop {
  symbol: string;
  side: "buy" | "sell";
  qty: number;
  price: number;
  time: number; // epoch en milisegundos
  stop: number;
}

// La hora de la orden y la de la ejecución pueden diferir en unos segundos
const ENTRY_TIME_MARGIN_MS = 5000;

/**
 * Riesgo inicial de cada operación (USD) a partir del stop de sus entradas.
 * Con entradas escalonadas suma todas; los contratos sin stop conocido usan la distancia media del resto.
 */
export function computeInitialRisk(
  trades: PairedTrade[],
  entries: EntryStop[]
): Map<string, { sl: number; riesgoUsd: number }> {
  const porOperacion = new Map<string, EntryStop[]>();
  for (const e of entries) {
    if (!e || !(e.qty > 0) || !(e.price > 0) || !(e.stop > 0) || !(e.time > 0)) continue;
    const dir = e.side === "buy" ? 1 : -1;
    if ((e.price - e.stop) * dir <= 0) continue; // un stop en beneficio no es el inicial
    const trade = trades
      .filter(
        (t) =>
          t.symbol === cleanSymbol(e.symbol) &&
          t.type === (dir === 1 ? "COMPRA" : "VENTA") &&
          e.time >= Date.parse(t.openTime) - ENTRY_TIME_MARGIN_MS &&
          e.time <= Date.parse(t.closeTime) + ENTRY_TIME_MARGIN_MS
      )
      .sort((a, b) => b.openTime.localeCompare(a.openTime))[0];
    if (!trade) continue;
    porOperacion.set(trade.id, [...(porOperacion.get(trade.id) ?? []), e]);
  }

  const out = new Map<string, { sl: number; riesgoUsd: number }>();
  for (const t of trades) {
    const es = porOperacion.get(t.id);
    if (!es) continue;
    const qty = es.reduce((s, e) => s + e.qty, 0);
    const distancia = es.reduce((s, e) => s + Math.abs(e.price - e.stop) * e.qty, 0) / qty;
    const primera = [...es].sort((a, b) => a.time - b.time)[0];
    out.set(t.id, {
      sl: primera.stop,
      riesgoUsd: round2(distancia * t.quantity * getPointValue(t.symbol)),
    });
  }
  return out;
}
