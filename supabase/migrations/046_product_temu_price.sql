ALTER TABLE products
  ADD COLUMN IF NOT EXISTS temu_price numeric(12, 2),
  ADD COLUMN IF NOT EXISTS temu_price_currency text;
