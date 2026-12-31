-- ==============================================================================
-- SIMULADOR (Paper Trading de TradingView): cuentas simuladas, exámenes de
-- fondeo en simulado y competiciones entre compañeros del equipo.
-- ==============================================================================
-- ORDEN DE EJECUCIÓN (importante):
--   1. Ejecuta este archivo en Supabase → SQL Editor ANTES de desplegar la web
--      con la sección Simulador y antes de que el sincronizador nuevo suba
--      cuentas Paper. Si el sincronizador sube una cuenta simulada sin estas
--      columnas, esa sincronización fallará con un error claro (las cuentas
--      reales de Tradovate no se ven afectadas: no usan estas columnas).
--   2. Después despliega la web (merge de la rama simulador-paper).
--   3. El lanzador de cada compañero descarga solo el sincronizador nuevo.
--
-- Es idempotente: se puede ejecutar varias veces sin romper nada.
-- No crea tablas nuevas ni cambia políticas RLS: las cuentas simuladas viven
-- en trading_accounts con tipo = 'simulada' y sus operaciones en trades con
-- real = false, así que heredan el patrón equipo-lee / dueño-escribe.
-- ==============================================================================

alter table public.trading_accounts
  add column if not exists competicion_id text,
  add column if not exists competicion_nombre text,
  add column if not exists firma_objetivo text,
  add column if not exists examen_inicio date,
  add column if not exists examen_plazo_dias integer;

comment on column public.trading_accounts.competicion_id is
  'Id interno de la competición de comunidad de TradingView (del labelLink). Agrupa las cuentas de los compañeros en la misma tabla.';
comment on column public.trading_accounts.competicion_nombre is
  'Nombre visible de la competición (p. ej. LA COMPE).';
comment on column public.trading_accounts.firma_objetivo is
  'Firma del examen simulado elegida por el dueño: Apex o Lucid. Null = sin examen configurado.';
comment on column public.trading_accounts.examen_inicio is
  'Fecha de inicio del examen simulado (la fija el dueño en la sección Simulador).';
comment on column public.trading_accounts.examen_plazo_dias is
  'Plazo del examen simulado en días (p. ej. 14 para dos semanas).';

-- Para agrupar la tabla de competiciones sin escanear todas las cuentas
create index if not exists trading_accounts_competicion_idx
  on public.trading_accounts (competicion_id)
  where competicion_id is not null;
