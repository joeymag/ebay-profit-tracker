-- Order Payment rows need the settlement-report VAT columns so Temu gross,
-- platform discount, service fee, and label postage can be posted correctly.

alter table public.temu_settlement_transactions
  add column if not exists retail_price numeric(12, 2),
  add column if not exists platform_discount numeric(12, 2),
  add column if not exists seller_discount numeric(12, 2),
  add column if not exists service_fee numeric(12, 2),
  add column if not exists platform_incentive numeric(12, 2),
  add column if not exists shipping numeric(12, 2),
  add column if not exists platform_incentive_shipping numeric(12, 2),
  add column if not exists product_tax numeric(12, 2),
  add column if not exists platform_incentive_tax numeric(12, 2),
  add column if not exists shipping_tax numeric(12, 2),
  add column if not exists buyer_gross numeric(12, 2),
  add column if not exists settlement_tax numeric(12, 2);

comment on column public.temu_settlement_transactions.retail_price is
  'Temu settlement Retail price, VAT exclusive.';
comment on column public.temu_settlement_transactions.platform_discount is
  'Temu settlement Platform discount, VAT exclusive, stored as a negative amount when Temu funded the discount.';
comment on column public.temu_settlement_transactions.seller_discount is
  'Temu settlement Seller discount, VAT exclusive, stored as a negative amount.';
comment on column public.temu_settlement_transactions.service_fee is
  'Temu Service fee (tax incl.), stored as a negative amount.';
comment on column public.temu_settlement_transactions.platform_incentive is
  'Temu settlement Platform incentive, VAT exclusive.';
comment on column public.temu_settlement_transactions.shipping is
  'Temu settlement Shipping, VAT exclusive.';
comment on column public.temu_settlement_transactions.platform_incentive_shipping is
  'Temu settlement Platform incentive - Shipping, VAT exclusive.';
comment on column public.temu_settlement_transactions.product_tax is
  'Temu settlement Product Tax.';
comment on column public.temu_settlement_transactions.platform_incentive_tax is
  'Temu settlement Platform incentive Tax.';
comment on column public.temu_settlement_transactions.shipping_tax is
  'Temu settlement Shipping Tax.';
comment on column public.temu_settlement_transactions.buyer_gross is
  'VAT-inclusive Temu gross sale: buyer paid plus any platform incentive.';
comment on column public.temu_settlement_transactions.settlement_tax is
  'Temu Product Tax plus Shipping Tax plus Platform incentive Tax used to check the 20% VAT split.';

notify pgrst, 'reload schema';
