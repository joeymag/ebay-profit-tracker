-- Temu settlement amounts from Finance CSV backfill and the order-amount API.
-- CSV Order Payment is the settled seller payout. Buyer gross is retail VAT-inclusive
-- plus shipping VAT-inclusive, which can differ from both customerPaid and stored revenue.

alter table public.orders
  add column if not exists temu_payout_actual numeric(12, 2),
  add column if not exists temu_customer_paid numeric(12, 2),
  add column if not exists temu_retail_gross numeric(12, 2),
  add column if not exists temu_refund_actual numeric(12, 2),
  add column if not exists temu_refund_original numeric(12, 2),
  add column if not exists temu_revenue_original numeric(12, 2),
  add column if not exists temu_settled_at timestamptz,
  add column if not exists temu_amount_retry_at timestamptz;

comment on column public.orders.temu_payout_actual is
  'Temu seller payout in GBP. Settled Order Payment from the finance CSV when present, otherwise the amount API estimated revenue.';
comment on column public.orders.temu_customer_paid is
  'Amount the buyer paid Temu in GBP, after Temu-funded discounts.';
comment on column public.orders.temu_retail_gross is
  'VAT-inclusive retail goods plus VAT-inclusive shipping in GBP. Used as the Temu buyer/gross sale when customerPaid is reduced by a Temu discount.';
comment on column public.orders.temu_refund_actual is
  'Temu settled refund amount in GBP, stored as a positive number.';
comment on column public.orders.temu_refund_original is
  'Refund amount previously stored on the order before Temu settlement refunds were imported.';
comment on column public.orders.temu_revenue_original is
  'Revenue stored before a clearly wrong Temu revenue value was corrected.';
comment on column public.orders.temu_settled_at is
  'When a settled Temu Order Payment was imported for this order.';
comment on column public.orders.temu_amount_retry_at is
  'When to retry Temu amount lookup after error 140020008 or a temporary amount failure.';

create index if not exists orders_temu_settled_at_idx
  on public.orders (temu_settled_at desc)
  where temu_payout_actual is not null;

create index if not exists orders_temu_amount_retry_at_idx
  on public.orders (temu_amount_retry_at)
  where temu_amount_retry_at is not null;

create table if not exists public.temu_settlement_transactions (
  id bigint generated always as identity primary key,
  txn_date date not null,
  transaction_type text not null,
  external_id text not null,
  product_details text,
  product_charges numeric(12, 2) not null default 0,
  other_amount numeric(12, 2) not null default 0,
  total numeric(12, 2) not null,
  currency text not null default 'GBP',
  temu_order_id text,
  shopify_id bigint,
  linked_by text,
  source_file text,
  imported_at timestamptz not null default now(),
  unique (transaction_type, external_id, txn_date, total)
);

comment on table public.temu_settlement_transactions is
  'Idempotent Temu Finance transactions: order payments, refunds, labels, reserves, and adjustments.';

create index if not exists temu_settlement_transactions_order_idx
  on public.temu_settlement_transactions (temu_order_id)
  where temu_order_id is not null;

create index if not exists temu_settlement_transactions_type_idx
  on public.temu_settlement_transactions (transaction_type, txn_date desc);

alter table public.temu_settlement_transactions enable row level security;

drop policy if exists "Authenticated can read Temu settlement transactions"
  on public.temu_settlement_transactions;
create policy "Authenticated can read Temu settlement transactions"
  on public.temu_settlement_transactions
  for select
  to authenticated
  using (true);

grant select on public.temu_settlement_transactions to authenticated;
grant all on public.temu_settlement_transactions to service_role;

notify pgrst, 'reload schema';
