-- ==============================================================================
-- FONDEO: estado de cada examen y retiros en proceso
-- Requiere antes supabase_expenses.sql. Se puede ejecutar varias veces sin perder datos.
--
-- Un examen ES un gasto de tipo "evaluacion" o "reset": aquí solo se guarda cómo acabó.
-- Sin fila = en curso. Al borrar el gasto se borra su estado.
-- ==============================================================================
begin;

do $$
begin
  if to_regprocedure('public.is_team_member()') is null or to_regclass('public.finance_expenses') is null then
    raise exception 'Ejecuta antes supabase_expenses.sql. No se ha cambiado nada.';
  end if;
end $$;

create table if not exists public.finance_exams (
  user_id uuid references public.profiles(id) on delete cascade not null,
  expense_id text references public.finance_expenses(id) on delete cascade not null,
  estado text not null
    check (estado in ('en_curso', 'aprobado', 'quemado', 'fondeada', 'fondeada_quemada')),
  updated_at timestamp with time zone default now() not null,
  primary key (user_id, expense_id)
);

-- Los retiros que ya existen quedan como cobrados
alter table public.finance_payouts
  add column if not exists estado text not null default 'cobrado'
  check (estado in ('en_proceso', 'cobrado'));

-- El equipo lee; cada uno gestiona lo suyo
alter table public.finance_exams enable row level security;
grant select, insert, update, delete on public.finance_exams to authenticated;
drop policy if exists "El equipo puede leer" on public.finance_exams;
drop policy if exists "Cada miembro gestiona lo suyo" on public.finance_exams;
create policy "El equipo puede leer" on public.finance_exams for select to authenticated
  using (public.is_team_member());
create policy "Cada miembro gestiona lo suyo" on public.finance_exams for all to authenticated
  using (public.is_team_member() and auth.uid() = user_id)
  with check (public.is_team_member() and auth.uid() = user_id);

commit;

-- Que la API vea los cambios enseguida
notify pgrst, 'reload schema';
