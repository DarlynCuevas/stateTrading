/**
 * Reglas por defecto de las cuentas de fondeo según su tamaño.
 * Un único sitio para que la sincronización, el Guardián y la detección de cuentas quemadas
 * usen siempre los mismos números.
 */

/**
 * Retorna el drawdown máximo estándar según el tamaño de cuenta si no está especificado
 */
export function getDefaultDrawdownMax(tamano: number): number {
  if (tamano <= 25000) return 1000;
  if (tamano <= 50000) return 2000;
  if (tamano <= 100000) return 3000;
  if (tamano <= 150000) return 4500;
  if (tamano <= 250000) return 6000;
  return 2500;
}

/** Tamaños de cuenta habituales en las prop firms. */
const ACCOUNT_SIZES = [25000, 50000, 100000, 150000, 250000];

/**
 * Deduce el tamaño de una cuenta nueva a partir de su saldo (el tamaño estándar más cercano).
 */
export function inferAccountSize(balance: number): number {
  if (!(balance > 0)) return 25000;
  return ACCOUNT_SIZES.reduce((best, size) =>
    Math.abs(size - balance) < Math.abs(best - balance) ? size : best
  );
}

/**
 * Retorna el objetivo de beneficio estándar de evaluación según tamaño
 */
export function getDefaultProfitTarget(tamano: number): number {
  if (tamano <= 25000) return 1500;
  if (tamano <= 50000) return 3000;
  if (tamano <= 100000) return 6000;
  if (tamano <= 150000) return 9000;
  return 3000;
}

/**
 * Drawdown trailing EOD (reglas oficiales de LucidFlex, también Apex):
 * al cierre de cada sesión el nivel de liquidación pasa a (mayor saldo de cierre − drawdown máximo),
 * nunca baja, y se bloquea en saldo inicial + 100 (25k: al superar 26.100 queda fijo en 25.100).
 * https://support.lucidtrading.com/en/articles/12945815-lucidflex-drawdown
 */
export function getTrailingLockLevel(saldoInicial: number): number {
  return saldoInicial + 100;
}

/** true si el tipo de drawdown guardado es trailing (EOD). "estatico"/"static" no se mueve. */
export function isTrailingDrawdown(drawdownTipo?: string | null): boolean {
  const t = String(drawdownTipo || "trailing").toLowerCase();
  return !t.startsWith("estat") && !t.startsWith("static");
}

/**
 * Empresa de fondeo deducida del id de la cuenta (o del broker guardado).
 * APEX… / PAAPEX… → Apex · LF… (LFE = LucidFlex evaluación) → Lucid.
 */
export function detectPropFirm(accountId: string, broker?: string | null): string | null {
  const id = String(accountId || "").toUpperCase();
  const b = String(broker || "").toLowerCase();
  if (id.startsWith("APEX") || id.startsWith("PAAPEX") || b.includes("apex")) return "Apex";
  if (id.startsWith("LF") || b.includes("lucid")) return "Lucid";
  return null;
}

/** Nombre para mostrar con la empresa delante: "Lucid · Evaluación 25k (02)". */
export function accountDisplayName(accountId: string, alias?: string | null, broker?: string | null): string {
  const base = (alias || accountId).trim();
  const firm = detectPropFirm(accountId, broker);
  if (!firm || base.toLowerCase().startsWith(firm.toLowerCase())) return base;
  return `${firm} · ${base}`;
}
