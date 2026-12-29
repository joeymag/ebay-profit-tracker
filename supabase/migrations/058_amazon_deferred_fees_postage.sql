-- Amazon deferred fees and Amazon-bought postage.
-- File only: do not apply from the local Amazon fees dry run.

alter table public.orders
  add column if not exists amazon_fees_deferred numeric(12, 2),
  add column if not exists amazon_ads_fee_deferred numeric(12, 2),
  add column if not exists amazon_fee_status text,
  add column if not exists amazon_fees_deferred_synced_at timestamptz,
  add column if not exists amazon_label_cost numeric(12, 2),
  add column if not exists amazon_label_status text,
  add column if not exists amazon_label_synced_at timestamptz,
  add column if not exists amazon_postage_source text, -- amazon_label | amazon_label_deferred | flat_2_69 | shopify_label | manual | fba | none
  add column if not exists amazon_fba boolean,
  add column if not exists amazon_return_label_cost numeric(12, 2),
  add column if not exists amazon_return_label_status text;

create index if not exists orders_amazon_fee_status_idx
  on public.orders (amazon_fee_status)
  where amazon_order_id is not null;

create index if not exists orders_amazon_postage_source_idx
  on public.orders (amazon_postage_source)
  where amazon_order_id is not null;
