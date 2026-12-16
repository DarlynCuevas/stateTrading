#!/usr/bin/env node

/**
 * StateTrading Desktop Sync Agent
 * Sincroniza las ejecuciones de TradingView Desktop (broker conectado, p. ej. Tradovate)
 * con la base de datos de StateTrading. Solo usa Node.js estándar (v22 o superior).
 *
 * Cómo funciona:
 *  - Se conecta a TradingView Desktop por el puerto de depuración 9222.
 *  - Para CADA cuenta del broker pide al broker, por su id, el saldo, el historial de órdenes y
 *    las ejecuciones de la sesión. No cambia la cuenta activa de TradingView ni lee la pantalla.
 *  - Envía las ejecuciones crudas a la web, que las empareja en operaciones (entradas escalonadas,
 *    cierres parciales y giros incluidos). Las posiciones aún abiertas se guardan al cerrarse.
 *
 * El broker solo ofrece las ejecuciones de la sesión en curso (00:00–23:00 de Madrid), así que el
 * sincronizador debe estar abierto mientras operas. Repite la sincronización cada hora.
 *
 * Opciones:
 *   --once      sincroniza una vez y sale
 *   --dry-run   lee TradingView y muestra lo que enviaría, sin subir nada
 *   --local     permite usar una URL localhost guardada en la configuración (desarrollo)
 */

import fs from "fs";
import path from "path";
import readline from "readline";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CONFIG_FILE = path.join(__dirname, ".sync-config.json");

const SUPABASE_URL = "https://uvhtbmnrxvjgklbqsdwv.supabase.co";
const SUPABASE_ANON_KEY = "sb_publishable_2ekGy6sfz9zwO4MqtQMAWg_50cQravb";
const DEFAULT_APP_URL = "https://state-trading-lake.vercel.app";
const DEFAULT_INTERVAL_MINUTES = 60;

const ARGS = new Set(process.argv.slice(2));
const ONCE = ARGS.has("--once");
const DRY_RUN = ARGS.has("--dry-run");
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
  try {
    const trading = window.TradingViewApi && window.TradingViewApi._tradingService && window.TradingViewApi._tradingService.trading();
    if (!trading) return { error: "TradingView no tiene activo el panel de trading", notReady: true };
    const broker = trading._activeBroker;
    if (!broker) return { error: "No hay ningún broker conectado en TradingView", notReady: true };
    const conn = broker._brokerConnection;
    if (!conn || typeof conn._restFetch !== "function" || typeof conn._currentRequestsEnvironment !== "function") {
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
      const entry = { accountId: acc.name, brokerAccountId: acc.id, balance: 0, executions: [], instruments: [] };

      try {
        const st = await get(env.accountStateRequestMetainfo(acc.id));
        entry.balance = Number(st && (st.balance != null ? st.balance : st.equity)) || 0;
      } catch (e) { warnings.push(acc.name + " · saldo: " + e.message); }

      // Instrumentos con actividad hoy: órdenes ejecutadas y posiciones abiertas
      const instruments = new Set();
      try {
        const hist = await get(env.ordersHistoryRequestMetainfo(acc.id));
        for (const o of hist || []) {
          if (o && o.instrument && ((Number(o.filledQty) || 0) > 0 || String(o.status).toLowerCase() === "filled")) instruments.add(o.instrument);
        }
      } catch (e) { warnings.push(acc.name + " · historial de órdenes: " + e.message); }
      try {
        const pos = await get(env.positionsRequestMetainfo(acc.id));
        for (const p of pos || []) if (p && p.instrument) instruments.add(p.instrument);
      } catch (e) { /* no todas las cuentas exponen posiciones */ }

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

async function extractTradingViewData(port = 9222) {
  let listRes;
  try {
    listRes = await fetch(`http://127.0.0.1:${port}/json/list`);
  } catch {
    throw notReady(
      `No se pudo conectar a TradingView Desktop en el puerto ${port}. ` +
        `Ábrelo con el acceso de sincronización (Abrir-TradingView).`
    );
  }

  const targets = await listRes.json();
  const chartTarget =
    targets.find((t) => t.type === "page" && /tradingview\.com\/chart/i.test(t.url)) ||
    targets.find((t) => t.type === "page" && /tradingview/i.test(t.url));
  if (!chartTarget || !chartTarget.webSocketDebuggerUrl) {
    throw notReady("No hay ningún gráfico abierto en TradingView Desktop.");
  }

  return new Promise((resolve, reject) => {
    const ws = new WebSocket(chartTarget.webSocketDebuggerUrl);
    const timer = setTimeout(() => {
      try { ws.close(); } catch {}
      reject(new Error("Tiempo de espera agotado al leer TradingView Desktop"));
    }, 60000);

    ws.onopen = () => {
      ws.send(
        JSON.stringify({
          id: 1,
          method: "Runtime.evaluate",
          params: { expression: EXTRACTOR_SCRIPT, awaitPromise: true, returnByValue: true },
        })
      );
    };
    ws.onmessage = (event) => {
      let data;
      try { data = JSON.parse(event.data); } catch { return; }
      if (data.id !== 1) return;
      clearTimeout(timer);
      ws.close();
      const res = data.result?.result?.value;
      if (!res) return reject(new Error("Respuesta vacía de TradingView"));
      if (res.error) return reject(res.notReady ? notReady(res.error) : new Error(res.error));
      resolve(res);
    };
    ws.onerror = (err) => {
      clearTimeout(timer);
      reject(new Error("Error en la conexión con TradingView: " + (err.message || "desconocido")));
    };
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
      `  · ${a.accountId}: $${Number(a.balance || 0).toLocaleString("es-ES")} · ${a.executions.length} ejecuciones hoy${syms}`
    );
  }
  for (const w of tvData.warnings || []) console.log(`  ⚠ ${w}`);
}

async function syncOnce(config, verbose) {
  const tvData = await extractTradingViewData();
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
    console.log(JSON.stringify(tvData.accounts, null, 2).slice(0, 4000));
    return null;
  }
  // Se inicia sesión en cada ciclo: el token de Supabase caduca a la hora
  const token = await authenticate(config.email, config.password);
  return uploadToStateTrading(config.appUrl, token, tvData);
}

async function main() {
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
  console.log(` 💡 Sincronización automática cada ${intervalMin} minutos.`);
  console.log("    Déjala abierta mientras operas (puedes minimizarla).");
  console.log("    El broker solo da las operaciones de la sesión en curso.");
  console.log("========================================================\n");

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

main();
