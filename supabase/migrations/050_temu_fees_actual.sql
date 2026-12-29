alter table public.orders
  add column if not exists temu_fees_actual numeric(12, 2),
  add column if not exists temu_adjustment_actual numeric(12, 2),
  add column if not exists temu_fees_synced_at timestamptz;

comment on column public.orders.temu_fees_actual is 'Actual Temu service/platform fees from Temu finance (GBP, tax inclusive where applicable).';
comment on column public.orders.temu_adjustment_actual is 'Actual Temu adjustments such as delayed fulfilment deductions (GBP). Shipping label costs stay in shipping_label_cost.';
comment on column public.orders.temu_fees_synced_at is 'When Temu fees were last synced from the Temu API.';

create index if not exists orders_temu_fees_synced_at_idx
  on public.orders (temu_fees_synced_at desc)
  where temu_fees_actual is not null;

create unique index if not exists orders_temu_order_id_uidx
  on public.orders (temu_order_id)
  where temu_order_id is not null and btrim(temu_order_id) <> '';
