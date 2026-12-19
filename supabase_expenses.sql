-- ==============================================================================
-- GASTOS DE FONDEO Y COBROS (PAYOUTS)
-- Requiere antes el cierre de acceso del equipo (public.is_team_member).
-- Se puede ejecutar varias veces sin perder datos.
--
-- No usar los nombres antiguos (prop_firm_expenses / prop_firm_payouts): las versiones
-- viejas de la web, al encontrarlas vacías, borraban los gastos guardados en el navegador.
-- ==============================================================================
begin;

do $$
begin
  if to_regprocedure('public.is_team_member()') is null then
    raise exception 'Falta cerrar el acceso: ejecuta antes el paso 2 de cerrar_acceso.sql. No se ha cambiado nada.';
  end if;
end $$;

create table if not exists public.finance_expenses (
  id text primary key,
  user_id uuid references public.profiles(id) on delete cascade not null,
  fecha date not null default current_date,
  empresa text not null,
  tipo text not null default 'evaluacion', -- evaluacion, reset, activacion_pa, suscripcion, plataforma, otro
  cuenta_id text,
  cuenta_alias text,
  monto numeric not null, -- USD
  notas text,
  created_at timestamp with time zone default now() not null
);

create table if not exists public.finance_payouts (
  id text primary key,
  user_id uuid references public.profiles(id) on delete cascade not null,
  fecha date not null default current_date,
  empresa text not null,
  cuenta_id text,
  cuenta_alias text,
  monto numeric not null, -- USD
  metodo text,
  notas text,
  created_at timestamp with time zone default now() not null
);

-- El equipo lee; cada uno gestiona lo suyo
do $$
declare t text;
begin
  foreach t in array array['finance_expenses', 'finance_payouts'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('drop policy if exists "El equipo puede leer" on public.%I', t);
    execute format('drop policy if exists "Cada miembro gestiona lo suyo" on public.%I', t);
    execute format(
      'create policy "El equipo puede leer" on public.%I for select to authenticated
         using (public.is_team_member())', t);
    execute format(
      'create policy "Cada miembro gestiona lo suyo" on public.%I for all to authenticated
         using (public.is_team_member() and auth.uid() = user_id)
         with check (public.is_team_member() and auth.uid() = user_id)', t);
  end loop;
end $$;

commit;

-- Que la API vea las tablas nuevas enseguida
notify pgrst, 'reload schema';
