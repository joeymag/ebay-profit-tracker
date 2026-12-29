alter table public.orders
  add column if not exists amazon_fees_actual numeric(12, 2),
  add column if not exists amazon_ads_fee_actual numeric(12, 2),
  add column if not exists amazon_fees_synced_at timestamptz;

create index if not exists orders_amazon_fees_synced_at_idx
  on public.orders (amazon_fees_synced_at desc)
  where amazon_fees_actual is not null;
