-- Failed QuickBooks posts after retries. Dry runs do not write journals.
-- Authenticated users can read the in-app failures list.

create table if not exists public.pipeline_failures (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  channel text not null,
  order_number text,
  marketplace_order_id text,
  doc_number text,
  error text not null,
  attempts integer not null default 3,
  notified boolean not null default false,
  uk_time text not null
);

create index if not exists pipeline_failures_created_at_idx
  on public.pipeline_failures (created_at desc);

alter table public.pipeline_failures enable row level security;

drop policy if exists "Authenticated can read pipeline failures" on public.pipeline_failures;
create policy "Authenticated can read pipeline failures"
  on public.pipeline_failures
  for select
  to authenticated
  using (true);

grant select on public.pipeline_failures to authenticated;
grant all on public.pipeline_failures to service_role;

notify pgrst, 'reload schema';
