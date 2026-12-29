-- Posted Timco supplier bills. Dry runs must not write this table.
-- Kept separate from quickbooks_posted_orders because supplier bills are not
-- marketplace sales or reversals, and the existing channel check only allows
-- ebay, amazon and temu.

create table if not exists public.quickbooks_posted_bills (
  vendor_id text not null,
  doc_number text not null,
  qb_txn_id text,
  txn_date date not null,
  net_amount numeric(12, 2) not null,
  vat_amount numeric(12, 2) not null,
  total_amount numeric(12, 2) not null,
  currency text not null default 'GBP',
  posted_at timestamptz not null default now(),
  primary key (vendor_id, doc_number)
);

create index if not exists quickbooks_posted_bills_posted_at_idx
  on public.quickbooks_posted_bills (posted_at desc);

alter table public.quickbooks_posted_bills enable row level security;

drop policy if exists "Authenticated can read posted bills" on public.quickbooks_posted_bills;
create policy "Authenticated can read posted bills"
  on public.quickbooks_posted_bills
  for select
  to authenticated
  using (true);

grant select on public.quickbooks_posted_bills to authenticated;
grant all on public.quickbooks_posted_bills to service_role;

notify pgrst, 'reload schema';
