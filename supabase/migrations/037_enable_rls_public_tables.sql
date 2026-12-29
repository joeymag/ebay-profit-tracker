-- Close public tables that were readable with the publishable key.
-- The website uses the service role, which bypasses RLS.
-- The phone app reads orders while signed in, so authenticated SELECT stays allowed.

alter table public.orders enable row level security;
alter table public.order_line_items enable row level security;
alter table public.products enable row level security;
alter table public.deleted_orders enable row level security;
alter table public.sync_runs enable row level security;
alter table public.ebay_listing_title_periods enable row level security;
alter table public.inventory_masters enable row level security;
alter table public.inventory_child_mappings enable row level security;
alter table public.inventory_consumption enable row level security;
alter table public.amazon_listings_cache enable row level security;
alter table public.amazon_reprice_events enable row level security;
alter table public.amazon_competitive_cache enable row level security;

drop policy if exists "Authenticated can read orders" on public.orders;
create policy "Authenticated can read orders"
  on public.orders
  for select
  to authenticated
  using (true);
