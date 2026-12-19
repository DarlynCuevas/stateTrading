-- ==============================================================================
-- MIGRACIÓN SUPABASE: PLANES DE TRADING (riesgo fijo por operación y muestra de N operaciones)
-- Ejecutar una vez en Supabase → SQL Editor.
-- ==============================================================================

create table if not exists public.trading_plans (
  id text primary key,
  user_id uuid references public.profiles(id) on delete cascade not null,
  nombre text not null,
  riesgo_por_operacion numeric not null default 100,   -- USD de stop por operación (1 R)
  tolerancia_usd numeric not null default 5,           -- margen sobre el stop antes de "fuera de plan"
  muestra_operaciones integer not null default 10,     -- operaciones para evaluar el método
  objetivo_usd numeric,                                -- objetivo de la prueba (LucidFlex 25k: 1250)
  consistencia_pct numeric,                            -- máx. % del mejor día (LucidFlex evaluación: 40)
  max_ops_dia integer,                                 -- opcional
  setup text,
  reglas text,
  -- Cuentas a las que se aplica: [{ "accountId": "LFE...", "desde": "2026-12-08" }]
  asignaciones jsonb not null default '[]'::jsonb,
  created_at timestamp with time zone default timezone('utc'::text, now()) not null,
  updated_at timestamp with time zone default timezone('utc'::text, now()) not null
);

alter table public.trading_plans enable row level security;

-- Igual que el resto de tablas: el equipo puede ver los planes, solo el dueño los modifica
drop policy if exists "Planes visibles por usuarios autenticados" on public.trading_plans;
create policy "Planes visibles por usuarios autenticados"
  on public.trading_plans for select
  to authenticated
  using (public.is_team_member());

drop policy if exists "Usuarios gestionan sus propios planes" on public.trading_plans;
create policy "Usuarios gestionan sus propios planes"
  on public.trading_plans for all
  to authenticated
  using (public.is_team_member() and auth.uid() = user_id)
  with check (public.is_team_member() and auth.uid() = user_id);
