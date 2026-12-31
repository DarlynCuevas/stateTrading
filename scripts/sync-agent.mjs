#!/usr/bin/env node

/**
 * StateTrading Desktop Sync Agent
 * Sincroniza las ejecuciones de TradingView Desktop (broker conectado, p. ej. Tradovate,
 * o Paper Trading para el Simulador) con la base de datos de StateTrading.
 * Solo usa Node.js estándar (v22 o superior).
 *
 * Cómo funciona:
 *  - Se conecta a TradingView Desktop por el puerto de depuración 9222.
 *  - Para CADA cuenta del broker pide al broker, por su id, el saldo, el historial de órdenes y
 *    las ejecuciones de la sesión. No cambia la cuenta activa de TradingView ni lee la pantalla.
 *  - Envía las ejecuciones crudas a la web, que las empareja en operaciones (entradas escalonadas,
 *    cierres parciales y giros incluidos). Las posiciones aún abiertas se guardan al cerrarse.
 *
 * El broker solo ofrece las ejecuciones de la sesión en curso (00:00–23:00 de Madrid), así que el
 * sincronizador debe estar abierto mientras operas.
 *
 * Paper Trading (Simulador): si el broker activo es Paper, se leen los saldos de TODAS las
 * cuentas Paper (exámenes y competiciones) y las ejecuciones de la cuenta activa, marcadas
 * como simuladas. Las operaciones de una competición solo se recogen mientras esa cuenta
 * esté seleccionada en TradingView. El stop inicial de Paper aún no se captura.
 *
 * Disparos: se queda escuchando los avisos internos de TradingView (orden ejecutada, movida o cancelada).
 * Cuando una entrada se ejecuta apunta su stop INICIAL en .disparos.json y, unos segundos después,
 * sincroniza. Una limitada cancelada no cuenta. Cada hora hace además una sincronización de respaldo.
 *
 * Opciones:
 *   --once      sincroniza una vez y sale
 *   --dry-run   lee TradingView y muestra lo que enviaría, sin subir nada
 *   --probar    se queda escuchando y muestra los disparos que detecta, sin subir nada
 *   --local     permite usar una URL localhost guardada en la configuración (desarrollo)
 */

import fs from "fs";
import path from "path";
import readline from "readline";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CONFIG_FILE = path.join(__dirname, ".sync-config.json");

const SHOTS_FILE = path.join(__dirname, ".disparos.json");

const SUPABASE_URL = "https://uvhtbmnrxvjgklbqsdwv.supabase.co";
const SUPABASE_ANON_KEY = "sb_publishable_2ekGy6sfz9zwO4MqtQMAWg_50cQravb";
const DEFAULT_APP_URL = "https://state-trading-lake.vercel.app";
const DEFAULT_INTERVAL_MINUTES = 60;

const ARGS = new Set(process.argv.slice(2));
const ONCE = ARGS.has("--once");
const DRY_RUN = ARGS.has("--dry-run");
const TEST_MODE = ARGS.has("--probar");
const ALLOW_LOCAL = ARGS.has("--local");

function askQuestion(query) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) =>
    rl.question(query, (ans) => {
      rl.close();
      resolve(ans.trim());
    })
  );
}

async function loadOrPromptConfig() {
  let config = {};
  if (fs.existsSync(CONFIG_FILE)) {
    try {
      config = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf-8"));
    } catch {
      config = {};
    }
  }

  console.log("\n========================================================");
  console.log("       StateTrading · Sincronizador de Escritorio       ");
  console.log("========================================================\n");

  const isLocalUrl = (u) => /localhost|127\.0\.0\.1/.test(u || "");
  if (!config.appUrl || (isLocalUrl(config.appUrl) && !ALLOW_LOCAL)) {
    config.appUrl = DEFAULT_APP_URL;
  }

  if (!config.email) {
    console.log("Configuración inicial (solo se pide la primera vez):");
    config.email = await askQuestion("Tu correo registrado en StateTrading: ");
  }
  if (!config.password) {
    config.password = await askQuestion("Tu contraseña de StateTrading: ");
  }

  fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2), "utf-8");
  return config;
}

async function authenticate(email, password) {
  const res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: SUPABASE_ANON_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  const data = await res.json();
  if (!res.ok || !data.access_token) {
    const err = new Error(data.error_description || data.msg || "Credenciales incorrectas en StateTrading");
    err.fatal = res.status === 400 || res.status === 401;
    throw err;
  }
  return data.access_token;
}

// Script que se ejecuta DENTRO de TradingView. Solo hace peticiones de lectura (GET) al broker.
const EXTRACTOR_SCRIPT = `(async function () {

// Paper Trading: saldos de todas las cuentas y ejecuciones de la activa.
// Solo lectura: no cambia la cuenta activa ni toca órdenes.
async function extractPaper(broker, conn) {
  const warnings = [];
  const current = broker.currentAccount ? String(broker.currentAccount()) : null;
  const metas = (await broker.accountsMetainfo()) || [];

  // Ejecuciones de la cuenta activa (allExecutions ignora el resto de cuentas)
  let executions = [];
  try {
    executions = ((await broker.allExecutions()) || []).map((e) => ({
      id: String(e.id),
      symbol: String(e.symbol || ""),
      side: Number(e.side) === 1 ? "buy" : "sell",
      qty: Math.abs(Number(e.qty)) || 0,
      price: Number(e.price) || 0,
      time: Number(e.time) < 1e12 ? Number(e.time) * 1000 : Number(e.time),
      commission: e.commission != null ? Math.abs(Number(e.commission)) : null,
      pointValue: Number(e.pointValue) > 0 ? Number(e.pointValue) : null,
    })).filter((e) => e.id && e.qty > 0 && e.price > 0 && e.symbol);
  } catch (e) { warnings.push("Paper · ejecuciones: " + e.message); }

  let positions = [];
  try {
    positions = ((conn && conn.positions ? await conn.positions() : []) || []).map((p) => ({
      symbol: String(p.symbol || ""),
      side: Number(p.side) === 1 ? "buy" : "sell",
    }));
  } catch (e) { /* posiciones opcionales */ }

  const out = metas.map((c) => {
    const id = String(c.id);
    const esCompeticion = c.groupId === "community" || c.trackingLabel === "paper_contest";
    const m = String(c.labelLink || "").match(/community-competitions\\\/([^\\/?#]+)/);
    let balance = 0;
    try { balance = Number(c.wBalance && c.wBalance.value ? c.wBalance.value() : 0) || 0; } catch (e) {}
    const activa = id === current;
    return {
      accountId: "PAPER-" + id,
      brokerAccountId: id,
      name: String(c.name || id),
      simulada: true,
      competicionId: esCompeticion && m ? m[1] : null,
      competicionNombre: esCompeticion ? String(c.name || "") : null,
      initialBalance: Number(c.initialBalance) || 0,
      balance,
      executions: activa ? executions : [],
      instruments: activa ? Array.from(new Set(executions.map((e) => e.symbol))) : [],
      orders: [],
      positions: activa ? positions : [],
      active: activa,
    };
  });
  if (out.length === 0) return { error: "Paper Trading no muestra ninguna cuenta", notReady: true };
  return { accounts: out, warnings };
}

  try {
    const trading = window.TradingViewApi && window.TradingViewApi._tradingService && window.TradingViewApi._tradingService.trading();
    if (!trading) return { error: "TradingView no tiene activo el panel de trading", notReady: true };
    const broker = trading._activeBroker;
    if (!broker) return { error: "No hay ningún broker conectado en TradingView", notReady: true };
    const conn = broker._brokerConnection;
    if (!conn || typeof conn._restFetch !== "function" || typeof conn._currentRequestsEnvironment !== "function") {
      // Sin acceso REST puede ser Paper Trading: se lee por su vía interna.
      if (broker && typeof broker.accountsMetainfo === "function" && typeof broker.allExecutions === "function") {
        return await extractPaper(broker, conn);
      }
      return { error: "Esta versión de TradingView no permite leer el broker (falta el acceso REST)" };
    }

    const env = conn._currentRequestsEnvironment();
    const flags = typeof conn._ensuredConfigFlags === "function" ? conn._ensuredConfigFlags() : {};
    const get = (meta) => conn._restFetch({
      requestMetainfo: meta,
      method: "GET",
      accessToken: conn._getAccessToken(),
      includeCredentials: flags.supportCredentialsHeader,
    });

    let accounts = (conn._accounts || []).map((a) => ({ id: String(a.id), name: String(a.name || a.id) }));
    const current = broker.currentAccount ? String(broker.currentAccount()) : null;
    if (accounts.length === 0 && current) accounts = [{ id: current, name: current }];

    const warnings = [];
    const out = [];

    for (const acc of accounts) {
      const entry = { accountId: acc.name, brokerAccountId: acc.id, balance: 0, executions: [], instruments: [], orders: [], positions: [], active: acc.id === current };

      try {
        const st = await get(env.accountStateRequestMetainfo(acc.id));
        entry.balance = Number(st && (st.balance != null ? st.balance : st.equity)) || 0;
      } catch (e) { warnings.push(acc.name + " · saldo: " + e.message); }

      // Instrumentos con actividad hoy: órdenes ejecutadas y posiciones abiertas
      const instruments = new Set();
      const orders = new Map();
      const addOrder = (o) => {
        if (!o || o.id == null) return;
        orders.set(String(o.id), {
          id: String(o.id),
          symbol: String(o.instrument || ""),
          side: String(o.side).toLowerCase() === "buy" || String(o.side) === "1" ? "buy" : "sell",
          type: String(o.type || "").toLowerCase(),
          status: String(o.status || "").toLowerCase(),
          qty: Math.abs(Number(o.qty)) || 0,
          filledQty: Math.abs(Number(o.filledQty)) || 0,
          avgPrice: Number(o.avgPrice) || 0,
          stopPrice: Number(o.stopPrice) || 0,
          parentId: o.parentId != null ? String(o.parentId) : null,
          parentType: o.parentType ? String(o.parentType).toLowerCase() : null,
          modified: (Number(o.lastModified) || 0) * (Number(o.lastModified) < 1e12 ? 1000 : 1),
        });
      };
      try {
        const hist = await get(env.ordersHistoryRequestMetainfo(acc.id));
        for (const o of hist || []) {
          addOrder(o);
          if (o && o.instrument && ((Number(o.filledQty) || 0) > 0 || String(o.status).toLowerCase() === "filled")) instruments.add(o.instrument);
        }
      } catch (e) { warnings.push(acc.name + " · historial de órdenes: " + e.message); }
      try {
        const pos = await get(env.positionsRequestMetainfo(acc.id));
        for (const p of pos || []) if (p && p.instrument) {
          instruments.add(p.instrument);
          entry.positions.push({ symbol: String(p.instrument), side: String(p.side).toLowerCase() === "buy" || String(p.side) === "1" ? "buy" : "sell" });
        }
      } catch (e) { /* no todas las cuentas exponen posiciones */ }
      // Órdenes vivas (aquí están los stops). Van después del historial: su estado es el más reciente
      try {
        for (const o of (await get(env.ordersRequestMetainfo(acc.id))) || []) addOrder(o);
      } catch (e) { warnings.push(acc.name + " · órdenes abiertas: " + e.message); }
      entry.orders = Array.from(orders.values());

      const raw = [];
      try { raw.push(...((await get(env.executionsRequestMetainfo(acc.id, {}))) || [])); }
      catch (e) { warnings.push(acc.name + " · ejecuciones: " + e.message); }
      for (const inst of instruments) {
        try { raw.push(...((await get(env.executionsRequestMetainfo(acc.id, { instrument: inst }))) || [])); }
        catch (e) { warnings.push(acc.name + " · ejecuciones " + inst + ": " + e.message); }
      }
      // Caché de la cuenta activa (mismo formato REST), por si acaso
      if (acc.id === current && Array.isArray(conn._restExecutions)) raw.push(...conn._restExecutions);

      const seen = new Set();
      for (const e of raw) {
        if (!e || e.id == null) continue;
        const id = String(e.id);
        if (seen.has(id)) continue;
        seen.add(id);
        const sideStr = String(e.side).toLowerCase();
        let time = Number(e.time);
        if (time < 1e12) time *= 1000; // el broker da segundos
        const commission = Number(e.commission);
        entry.executions.push({
          id,
          symbol: String(e.instrument || e.symbol || ""),
          side: sideStr === "buy" || sideStr === "1" ? "buy" : "sell",
          qty: Math.abs(Number(e.qty)) || 0,
          price: Number(e.price) || 0,
          time,
          commission: commission ? Math.abs(commission) : null,
        });
      }
      entry.instruments = Array.from(instruments);
      out.push(entry);
    }

    return { accounts: out, warnings };
  } catch (e) {
    return { error: e.message };
  }
})()`;

// Error de "TradingView todavía no está listo" (recién abierto: puerto, gráfico o broker sin cargar).
// Se trata como el caso sin cuentas: se espera y se reintenta en vez de esperar el intervalo entero.
function notReady(message) {
  const err = new Error(message);
  err.noAccounts = true;
  return err;
}

/** Gráficos abiertos en TradingView Desktop (puede haber varios; el broker solo está conectado en alguno). */
async function listChartTargets(port = 9222) {
  let listRes;
  try {
    listRes = await fetch(`http://127.0.0.1:${port}/json/list`);
  } catch {
    throw notReady(
      `No se pudo conectar a TradingView Desktop en el puerto ${port}. ` +
        `Ábrelo con el acceso de sincronización (Abrir-TradingView).`
    );
  }
  const targets = (await listRes.json()).filter((t) => t.type === "page" && t.webSocketDebuggerUrl);
  const charts = targets.filter((t) => /tradingview\.com\/chart/i.test(t.url));
  const out = charts.length ? charts : targets.filter((t) => /tradingview\.com/i.test(t.url));
  if (out.length === 0) throw notReady("No hay ningún gráfico abierto en TradingView Desktop.");
  return out;
}

/** Ejecuta un script en una pestaña y devuelve su valor. */
function evaluateIn(target, expression, timeoutMs) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    const timer = setTimeout(() => {
      try { ws.close(); } catch {}
      reject(new Error("Tiempo de espera agotado al leer TradingView Desktop"));
    }, timeoutMs);

    ws.onopen = () => {
      ws.send(
        JSON.stringify({
          id: 1,
          method: "Runtime.evaluate",
          params: { expression, awaitPromise: true, returnByValue: true },
        })
      );
    };
    ws.onmessage = (event) => {
      let data;
      try { data = JSON.parse(event.data); } catch { return; }
      if (data.id !== 1) return;
      clearTimeout(timer);
      ws.close();
      const r = data.result;
      if (r && r.exceptionDetails) {
        const d = r.exceptionDetails;
        reject(new Error("TradingView rechazó la lectura: " + (d.exception?.description || d.text || "excepción sin detalle")));
        return;
      }
      resolve(r?.result?.value);
    };
    ws.onerror = (err) => {
      clearTimeout(timer);
      reject(new Error("Error en la conexión con TradingView: " + (err.message || "desconocido")));
    };
  });
}

// ¿Esta pestaña tiene el broker conectado? Devuelve el número de cuentas (0 = no)
const BROKER_CHECK = `(() => { try {
  const b = window.TradingViewApi._tradingService.trading()._activeBroker;
  const c = b && b._brokerConnection;
  if (!b) return 0;
  // Paper Trading no expone acceso REST, pero sí cuentas y ejecuciones internas
  if (typeof b.accountsMetainfo === "function" && typeof b.allExecutions === "function" &&
      !(c && typeof c._restFetch === "function")) {
    return b.currentAccount && b.currentAccount() ? 1 : 0;
  }
  if (!c || typeof c._restFetch !== "function") return 0;
  return (c._accounts || []).length || (b.currentAccount && b.currentAccount() ? 1 : 0);
} catch (e) { return 0; } })()`;

/** Pestaña del gráfico que tiene el broker conectado. */
async function findBrokerTarget() {
  const charts = await listChartTargets();
  for (const t of charts) {
    const n = await evaluateIn(t, BROKER_CHECK, 8000).catch(() => 0);
    if (n > 0) return t;
  }
  throw notReady(
    charts.length > 1
      ? `Hay ${charts.length} gráficos abiertos y ninguno tiene el broker conectado.`
      : "No hay ningún broker conectado en TradingView"
  );
}

async function extractTradingViewData() {
  // TradingView a veces devuelve vacío en la segunda lectura seguida
  // (comprobación de broker + extracción): se reintenta unas veces.
  let ultimoError = null;
  for (let intento = 1; intento <= 3; intento++) {
    try {
      const res = await evaluateIn(await findBrokerTarget(), EXTRACTOR_SCRIPT, 60000);
      if (!res) throw new Error("Respuesta vacía de TradingView");
      if (res.error) throw res.notReady ? notReady(res.error) : new Error(res.error);
      return res;
    } catch (e) {
      ultimoError = e;
      if (e.noAccounts || intento === 3) throw e;
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
  throw ultimoError;
}

// ─── Disparos: stop inicial de cada entrada ─────────────────────────────────

const MARGEN_MS = 5000; // un stop tocado hasta 5 s después de la entrada sigue siendo el inicial
const DIAS_GUARDADOS = 4;

function loadShots() {
  try {
    const d = JSON.parse(fs.readFileSync(SHOTS_FILE, "utf-8"));
    return { pendientes: d.pendientes || {}, entradas: d.entradas || {} };
  } catch {
    return { pendientes: {}, entradas: {} };
  }
}

/**
 * Actualiza el registro de disparos con las órdenes leídas y devuelve lo nuevo.
 *  - Entrada sin ejecutar: se recuerda su stop (puede cambiar). Si se cancela, se olvida.
 *  - Entrada ejecutada: se guarda su stop y ya no se toca, aunque luego se mueva.
 *  - Si no se sabe si el stop ya se había movido (el sincronizador no estaba escuchando), no se guarda.
 * @param escuchandoDesde  instante (ms) desde el que se reciben los avisos, o null
 */
export function trackShots(shots, accounts, escuchandoDesde, now = Date.now()) {
  const nuevos = [];
  for (const acc of accounts) {
    const orders = acc.orders || [];
    const stops = orders.filter((o) => (o.type === "stop" || o.type === "stoplimit") && o.stopPrice > 0);
    const vivo = (o) => o.status !== "cancelled" && o.status !== "rejected" && o.status !== "filled";

    const entradas = findEntries(orders);

    for (const o of orders) {
      if (o.parentId) continue; // stop u objetivo de otra orden
      const key = `${acc.accountId}:${o.id}`;
      const contrario = (s) => s.symbol === o.symbol && s.side !== o.side;
      const propio = stops.find((s) => s.parentId === o.id && contrario(s));

      if (o.status !== "filled") {
        // Una ejecución parcial cancelada también es un disparo: conserva el stop pendiente
        if (vivo(o)) {
          if (propio) shots.pendientes[key] = { stop: propio.stopPrice, visto: now };
        } else if (!(o.filledQty > 0)) {
          delete shots.pendientes[key];
        }
        if (!(o.filledQty > 0) || vivo(o)) continue;
      }

      const e = shots.entradas[key];
      if (e && e.stop) continue; // stop inicial ya guardado

      const abierta =
        entradas.get(o.id) === true && (acc.positions || []).some((p) => p.symbol === o.symbol && p.side === o.side);
      const pendiente = shots.pendientes[key];
      // Sin stop propio, vale el que protege la posición abierta (puesto a mano o compartido)
      const stop = propio || (abierta ? stops.find((s) => vivo(s) && contrario(s)) : undefined);
      if (!propio && !pendiente && !entradas.has(o.id)) continue; // orden de cierre

      const hora = e ? e.hora : o.modified || now;
      const fiable =
        stop && (stop.modified <= hora + MARGEN_MS || (acc.active && escuchandoDesde && escuchandoDesde <= hora));
      let precio = pendiente ? pendiente.stop : fiable ? stop.stopPrice : null;
      // Un stop en beneficio o en la entrada no es el inicial
      if (precio && (o.side === "buy" ? precio >= o.avgPrice : precio <= o.avgPrice)) precio = null;

      shots.entradas[key] = {
        cuenta: acc.accountId, orden: o.id, symbol: o.symbol, side: o.side,
        qty: o.filledQty || o.qty, precio: o.avgPrice, hora, stop: precio,
      };
      delete shots.pendientes[key];
      if (!e || precio) nuevos.push(shots.entradas[key]);
    }
  }
  const limite = now - DIAS_GUARDADOS * 86400000;
  for (const [k, e] of Object.entries(shots.entradas)) if (e.hora < limite) delete shots.entradas[k];
  for (const [k, p] of Object.entries(shots.pendientes)) if (p.visto < limite) delete shots.pendientes[k];
  return nuevos;
}

/**
 * Recorre las órdenes ejecutadas y dice cuáles abren o amplían posición (id → ¿sigue abierta?).
 * Las que solo cierran no aparecen.
 */
function findEntries(orders) {
  const porSimbolo = new Map();
  for (const o of orders) {
    if (!(o.filledQty > 0 || o.status === "filled")) continue;
    if (!porSimbolo.has(o.symbol)) porSimbolo.set(o.symbol, []);
    porSimbolo.get(o.symbol).push(o);
  }
  const out = new Map();
  for (const lista of porSimbolo.values()) {
    lista.sort((a, b) => a.modified - b.modified || a.id.localeCompare(b.id, undefined, { numeric: true }));
    let neto = 0;
    let tramo = [];
    for (const o of lista) {
      const q = (o.side === "buy" ? 1 : -1) * (o.filledQty || o.qty);
      const antes = neto;
      neto += q;
      if (antes !== 0 && Math.sign(neto) !== Math.sign(antes)) {
        tramo.forEach((id) => out.set(id, false)); // la posición anterior se cerró
        tramo = [];
      }
      if (neto !== 0 && Math.sign(neto) === Math.sign(q)) {
        tramo.push(o.id);
        out.set(o.id, true);
      }
    }
  }
  return out;
}

const shots = loadShots();
let listeningSince = null;

/** Lee TradingView y pone al día el registro de disparos. */
async function readAndTrack() {
  const tvData = await extractTradingViewData();
  const nuevos = trackShots(shots, tvData.accounts || [], listeningSince);
  if (!DRY_RUN) fs.writeFileSync(SHOTS_FILE, JSON.stringify(shots, null, 2), "utf-8");
  for (const e of nuevos) {
    const dist = e.stop ? Math.abs(e.precio - e.stop) : null;
    console.log(
      `[${new Date().toLocaleTimeString("es-ES")}] 🎯 ${e.side === "buy" ? "COMPRA" : "VENTA"} ${e.symbol} ×${e.qty} a ${e.precio} · ${e.cuenta} · ` +
        (dist ? `stop inicial ${e.stop} (${Number(dist.toFixed(4))} puntos)` : "sin stop inicial conocido")
    );
  }
  // A la web van solo las entradas con stop conocido, no las órdenes
  for (const a of tvData.accounts || []) {
    a.entries = Object.values(shots.entradas)
      .filter((e) => e.cuenta === a.accountId && e.stop)
      .map((e) => ({ symbol: e.symbol, side: e.side, qty: e.qty, price: e.precio, time: e.hora, stop: e.stop }));
    delete a.orders;
    delete a.positions;
    delete a.active;
  }
  return tvData;
}

// Se suscribe a los avisos del broker dentro de TradingView. Solo escucha: no toca ninguna orden.
const LISTENER_SCRIPT = `(() => { try {
  const b = window.TradingViewApi._tradingService.trading()._activeBroker;
  if (!b || !b._brokerConnection) return "sin-broker";
  const prev = window.__stateTradingListener;
  if (prev && prev.broker === b) return "ok";
  const names = ["orderUpdate", "executionUpdate", "ordersFullUpdate", "currentAccountUpdate"];
  if (prev) for (const n of names) { try { prev.broker[n].unsubscribe(prev, prev.fn); } catch (e) {} }
  const l = { broker: b, fn: () => { try { window.stateTradingEvent("orden"); } catch (e) {} } };
  if (!b.orderUpdate || typeof b.orderUpdate.subscribe !== "function") return "sin-avisos";
  for (const n of names) if (b[n] && typeof b[n].subscribe === "function") b[n].subscribe(l, l.fn);
  window.__stateTradingListener = l;
  return "nuevo";
} catch (e) { return "error: " + e.message; } })()`;

/**
 * Escucha los avisos de la pestaña del broker y llama a onEvent. Resuelve cuando se pierde la
 * conexión (pestaña cerrada o recargada, broker desconectado) para volver a conectar.
 */
async function listenOnce(onEvent) {
  const target = await findBrokerTarget();
  await new Promise((resolve, reject) => {
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    let id = 0;
    let sinRespuesta = 0;
    const send = (method, params = {}) => ws.send(JSON.stringify({ id: ++id, method, params }));
    const install = () => send("Runtime.evaluate", { expression: LISTENER_SCRIPT, returnByValue: true });
    // Comprobación local de que la suscripción sigue viva. No consulta al broker ni sincroniza.
    const check = setInterval(() => {
      if (++sinRespuesta > 2) return end();
      try { install(); } catch { end(); }
    }, 60000);
    const end = (err) => {
      clearInterval(check);
      listeningSince = null;
      try { ws.close(); } catch {}
      if (err) reject(err); else resolve();
    };
    ws.onopen = () => {
      send("Runtime.enable");
      send("Runtime.addBinding", { name: "stateTradingEvent" });
      install();
    };
    ws.onmessage = (event) => {
      let d;
      try { d = JSON.parse(event.data); } catch { return; }
      if (d.method === "Runtime.bindingCalled" && d.params?.name === "stateTradingEvent") return onEvent();
      const v = d.result?.result?.value;
      if (typeof v !== "string") return;
      sinRespuesta = 0;
      if (v === "ok" || v === "nuevo") {
        if (v === "nuevo" || !listeningSince) {
          listeningSince = Date.now();
          onEvent();
        }
      } else {
        end(v === "sin-broker" ? undefined : new Error(`TradingView no permite escuchar los disparos (${v})`));
      }
    };
    ws.onclose = () => end();
    ws.onerror = () => end();
  });
}

async function uploadToStateTrading(appUrl, token, tvData) {
  const syncEndpoint = `${appUrl.replace(/\/+$/, "")}/api/tradingview/sync`;
  const res = await fetch(syncEndpoint, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ accounts: tvData.accounts }),
  });
  let data = {};
  try { data = await res.json(); } catch {}
  if (!res.ok || data.error) {
    throw new Error(data.error || `Error HTTP ${res.status} al subir a StateTrading`);
  }
  return data;
}

function printAccounts(tvData) {
  for (const a of tvData.accounts || []) {
    const syms = a.instruments?.length ? ` [${a.instruments.join(", ")}]` : "";
    console.log(
      `  · ${a.simulada ? (a.name || a.accountId) + " (simulada)" : a.accountId}: $${Number(a.balance || 0).toLocaleString("es-ES")} · ${a.executions.length} ejecuciones${a.simulada ? "" : " hoy"}${syms}`
    );
  }
  for (const w of tvData.warnings || []) console.log(`  ⚠ ${w}`);
}

/** Huella de las ejecuciones: si no cambia, no hay nada nuevo que subir. */
const fillsKey = (tvData) =>
  (tvData.accounts || [])
    .map((a) => `${a.accountId}:${Math.round(Number(a.balance || 0) * 100)}:${a.executions.map((e) => e.id).sort().join(",")}`)
    .join("|");
let lastFills = null;

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const hora = () => new Date().toLocaleTimeString("es-ES");

/**
 * Escucha sin parar. Con cada aviso lee el stop enseguida; si además hay ejecuciones nuevas,
 * sincroniza 15 s después (el broker tarda en actualizar el saldo y un saldo viejo movería mal el drawdown).
 */
async function listenForever(config) {
  let leyendo = false;
  let otraVez = false;
  let subida = null; // la lectura del stop no espera a la subida
  const programarSubida = () => {
    clearTimeout(subida);
    subida = setTimeout(async () => {
      try {
        const result = await syncOnce(config, false);
        console.log(`[${hora()}] ✓ ${result?.message || "Al día"}`);
      } catch (e) {
        console.log(`[${hora()}] ⚠ ${e.message.split("\n")[0]}`);
      }
    }, 15000);
  };
  const onEvent = async () => {
    if (leyendo) { otraVez = true; return; }
    leyendo = true;
    do {
      otraVez = false;
      await wait(1500); // los avisos llegan en ráfaga
      try {
        const tvData = await readAndTrack();
        const key = fillsKey(tvData);
        if (key !== lastFills) {
          if (TEST_MODE) {
            if (lastFills !== null) console.log(`[${hora()}] (prueba) Ejecución nueva: aquí se sincronizaría.`);
            lastFills = key;
          } else {
            programarSubida();
          }
        }
      } catch (e) {
        console.log(`[${hora()}] ⚠ ${e.message.split("\n")[0]}`);
      }
    } while (otraVez);
    leyendo = false;
  };

  let avisado = "";
  while (true) {
    let msg = "Se perdió la conexión con el broker; reconectando...";
    try {
      await listenOnce(() => { avisado = ""; onEvent(); });
    } catch (e) {
      msg = e.message.split("\n")[0];
    }
    if (msg !== avisado) console.log(`[${hora()}] ⚠ ${msg}`);
    avisado = msg;
    await wait(15000);
  }
}

async function syncOnce(config, verbose) {
  const tvData = await readAndTrack();
  // Recién abierto, TradingView tarda en conectar el broker y no da ninguna cuenta.
  // Antes se subía igual y salía "Sincronización correcta: 0 operaciones en 0 cuentas".
  if (!tvData.accounts || tvData.accounts.length === 0) {
    const err = new Error(
      "TradingView todavía no muestra ninguna cuenta del broker. " +
        "Abre el panel de trading y comprueba que la cuenta está conectada; se reintenta en 1 minuto."
    );
    err.noAccounts = true;
    throw err;
  }
  if (verbose) {
    console.log("Cuentas leídas en TradingView:");
    printAccounts(tvData);
  }
  if (DRY_RUN) {
    console.log("\n(--dry-run) No se ha subido nada. Datos que se enviarían:");
    console.log(JSON.stringify(tvData.accounts, null, 2).slice(0, 12000));
    return null;
  }
  // Se inicia sesión en cada ciclo: el token de Supabase caduca a la hora
  const token = await authenticate(config.email, config.password);
  const result = await uploadToStateTrading(config.appUrl, token, tvData);
  lastFills = fillsKey(tvData);
  return result;
}

async function main() {
  if (TEST_MODE) {
    console.log("Modo prueba: escuchando tus disparos. No se sube nada. Ctrl+C para salir.\n");
    return listenForever(null);
  }
  const config = await loadOrPromptConfig();
  const intervalMin = Number(config.intervalMinutes) > 0 ? Number(config.intervalMinutes) : DEFAULT_INTERVAL_MINUTES;

  // Si TradingView aún no da cuentas, se reintenta al minuto en vez de esperar el intervalo entero
  let retrySoon = false;

  try {
    if (!DRY_RUN) {
      process.stdout.write(`Comprobando acceso a StateTrading (${config.email})... `);
      await authenticate(config.email, config.password);
      console.log("✓");
    }
    // Si el lanzador acaba de abrir TradingView, el broker tarda en conectar: se espera hasta 3 minutos
    let result;
    for (let intento = 1; ; intento++) {
      try {
        result = await syncOnce(config, true);
        break;
      } catch (e) {
        if (!e.noAccounts || intento >= 12) throw e;
        if (intento === 1) console.log("\n⏳ TradingView todavía está conectando la cuenta del broker. Esperando...");
        await new Promise((r) => setTimeout(r, 15000));
      }
    }
    if (result) {
      console.log(`\n✓ ${result.message}`);
      for (const c of result.cuentas || []) console.log(`   - ${c}`);
    }
  } catch (err) {
    console.error("\n❌ ERROR:", err.message);
    retrySoon = Boolean(err.noAccounts);
    if (err.fatal) {
      console.log("\nSi cambiaste de contraseña, borra este archivo y vuelve a abrir el sincronizador:");
      console.log(CONFIG_FILE);
      await new Promise((r) => setTimeout(r, 10000));
      process.exit(1);
    }
    if (ONCE || DRY_RUN) process.exit(1);
  }

  if (ONCE || DRY_RUN) return;

  console.log("\n========================================================");
  console.log(" 🎯 Escuchando tus disparos: se guardan solos al ejecutarse.");
  console.log(` 💡 Sincronización de respaldo cada ${intervalMin} minutos.`);
  console.log("    Déjala abierta mientras operas (puedes minimizarla).");
  console.log("    El broker solo da las operaciones de la sesión en curso.");
  console.log("========================================================\n");

  listenForever(config);

  while (true) {
    await new Promise((r) => setTimeout(r, (retrySoon ? 1 : intervalMin) * 60 * 1000));
    const now = new Date().toLocaleTimeString("es-ES");
    try {
      const result = await syncOnce(config, false);
      console.log(`[${now}] ✓ ${result?.message || "Al día"}`);
      retrySoon = false;
    } catch (loopErr) {
      console.log(`[${now}] ⚠ ${loopErr.message.split("\n")[0]}`);
      retrySoon = Boolean(loopErr.noAccounts);
    }
  }
}

// Se puede importar en las pruebas sin arrancar el agente
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(__filename)) main();
