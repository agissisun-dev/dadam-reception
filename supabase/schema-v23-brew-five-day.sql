-- V23: optional fermentation duration. NULL preserves legacy three-day behavior.
-- Additive only: no existing dates, rows, pairs, status or RLS are changed.
alter table public.brew_jobs
  add column if not exists fermentation_days integer
  check (fermentation_days in (3, 5));
