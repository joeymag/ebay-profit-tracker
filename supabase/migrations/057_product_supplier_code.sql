-- Optional supplier code for catalog products.
-- Additive only: nullable column, no data changes.
-- Do not apply until the Missing costs screen has been reviewed.

alter table public.products
  add column if not exists supplier_code text;
