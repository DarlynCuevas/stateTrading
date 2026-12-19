"use client";

import * as React from "react";
import { createClient } from "@/lib/supabase/client";
import { getSyncHealth, formatElapsed } from "@/lib/sync-health";

const CHECK_EVERY_MS = 60 * 1000;

interface SyncStatusProps {
  userId: string;
  /** Solo el dueño puede abrir el sincronizador */
  onOpenSync?: () => void;
  /** Hay una subida más reciente que los datos en pantalla */
  onNewSync: () => void;
}

/** Hace cuánto subió datos el sincronizador. En rojo si lleva demasiado con el mercado abierto. */
export function SyncStatus({ userId, onOpenSync, onNewSync }: SyncStatusProps) {
  const [state, setState] = React.useState<{ last: string | null; now: number; failed: boolean } | null>(null);
  const onNewSyncRef = React.useRef(onNewSync);
  React.useEffect(() => {
    onNewSyncRef.current = onNewSync;
  }, [onNewSync]);

  React.useEffect(() => {
    let cancelled = false;
    let previous: string | null | undefined;
    const supabase = createClient();

    async function check() {
      const { data, error } = await supabase
        .from("trading_accounts")
        .select("updated_at")
        .eq("user_id", userId)
        .order("updated_at", { ascending: false })
        .limit(1);
      if (cancelled) return;
      if (error) {
        setState({ last: null, now: Date.now(), failed: true });
        return;
      }
      const last: string | null = data?.[0]?.updated_at ?? null;
      setState({ last, now: Date.now(), failed: false });
      if (previous !== undefined && last !== previous) onNewSyncRef.current();
      previous = last;
    }

    check();
    const interval = setInterval(check, CHECK_EVERY_MS);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [userId]);

  if (!state) return null;

  const health = state.failed ? "unknown" : getSyncHealth(state.last, new Date(state.now));
  const elapsed = state.last ? formatElapsed(state.now - new Date(state.last).getTime()) : null;
  const text = state.failed
    ? "Sincronización sin comprobar"
    : elapsed
    ? `Última subida hace ${elapsed}`
    : "Nunca sincronizado";
  const title =
    health === "late"
      ? "El sincronizador no está subiendo datos. Ábrelo antes de que cierre la sesión o perderás las operaciones de hoy."
      : health === "closed"
      ? "Mercado cerrado"
      : text;

  return (
    <button
      type="button"
      onClick={onOpenSync}
      disabled={!onOpenSync}
      title={title}
      className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap ${
        onOpenSync ? "cursor-pointer" : "cursor-default"
      } ${
        health === "late"
          ? "bg-rose-500/15 text-rose-600 dark:text-rose-400 border border-rose-500/40"
          : "bg-slate-100 dark:bg-slate-800/60 text-slate-500 dark:text-slate-400"
      }`}
    >
      <span
        className={`h-2 w-2 rounded-full shrink-0 ${
          health === "late" ? "bg-rose-500" : health === "ok" ? "bg-emerald-500" : "bg-slate-400"
        }`}
      />
      <span className="hidden lg:inline">{text}</span>
      <span className="lg:hidden">{state.failed ? "?" : elapsed ?? "Sin datos"}</span>
    </button>
  );
}
