-- Status log for the marketplace order sync and QuickBooks dry-run pipeline.
-- Dry runs write a row here. They do not write QuickBooks journals.

create table if not exists public.pipeline_runs (
  id uuid primary key default gen_random_uuid(),
  started_at timestamptz not null default now(),
  completed_at timestamptz,
  trigger text not null,
  dry_run boolean not null default true,
  status text not null default 'running',
  posting_switches jsonb not null default '{}'::jsonb,
  imported jsonb not null default '{}'::jsonb,
  held jsonb not null default '{}'::jsonb,
  would_post jsonb not null default '{}'::jsonb,
  settlement_api jsonb not null default '{}'::jsonb,
  error text
);

create index if not exists pipeline_runs_started_at_idx
  on public.pipeline_runs (started_at desc);

alter table public.pipeline_runs enable row level security;

drop policy if exists "Authenticated can read pipeline runs" on public.pipeline_runs;
create policy "Authenticated can read pipeline runs"
  on public.pipeline_runs
  for select
  to authenticated
  using (true);

grant select on public.pipeline_runs to authenticated;
grant all on public.pipeline_runs to service_role;

notify pgrst, 'reload schema';
