-- Record of marketplace orders and payouts already sent to QuickBooks.
-- Dry-run does not write these rows. Posting uses them to prevent duplicates.

create table if not exists public.quickbooks_posted_orders (
  channel text not null check (channel in ('ebay', 'amazon', 'temu')),
  marketplace_order_id text not null,
  entry_kind text not null check (entry_kind in ('sale', 'reversal')),
  shopify_id bigint,
  order_number text,
  qb_txn_id text,
  qb_doc_number text,
  gross_sale numeric(12, 2) not null,
  tax numeric(12, 2) not null default 0,
  shipping_charged numeric(12, 2) not null default 0,
  fees numeric(12, 2),
  ads_fee numeric(12, 2),
  postage numeric(12, 2),
  clearing_amount numeric(12, 2) not null,
  currency text not null default 'GBP',
  posted_at timestamptz not null default now(),
  primary key (channel, marketplace_order_id, entry_kind)
);

create index if not exists quickbooks_posted_orders_posted_at_idx
  on public.quickbooks_posted_orders (posted_at desc);

alter table public.quickbooks_posted_orders enable row level security;

create table if not exists public.quickbooks_posted_payouts (
  channel text not null check (channel in ('ebay', 'amazon', 'temu')),
  payout_id text not null,
  qb_txn_id text,
  qb_doc_number text,
  amount numeric(12, 2) not null,
  currency text not null default 'GBP',
  bank_account text,
  posted_at timestamptz not null default now(),
  primary key (channel, payout_id)
);

alter table public.quickbooks_posted_payouts enable row level security;

create table if not exists public.quickbooks_payout_holds (
  channel text not null check (channel in ('ebay', 'amazon', 'temu')),
  payout_id text not null,
  amount numeric(12, 2),
  currency text,
  paid_at timestamptz,
  reason text not null,
  held_at timestamptz not null default now(),
  primary key (channel, payout_id)
);

alter table public.quickbooks_payout_holds enable row level security;
