-- Margen sobre el stop en los planes de trading (ejecutar una vez en Supabase → SQL Editor)
alter table public.trading_plans add column if not exists tolerancia_usd numeric not null default 5;
