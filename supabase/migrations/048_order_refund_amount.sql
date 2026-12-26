alter table public.orders
  add column if not exists refund_amount numeric(12, 2) not null default 0,
  add column if not exists refunded_at timestamptz;

comment on column public.orders.refund_amount is 'Amount refunded to the buyer. Original revenue stays in revenue; profit uses revenue minus refund_amount.';
comment on column public.orders.refunded_at is 'When the marketplace or Shopify recorded the refund.';

create index if not exists orders_refunded_at_idx
  on public.orders (refunded_at desc)
  where refund_amount > 0;
