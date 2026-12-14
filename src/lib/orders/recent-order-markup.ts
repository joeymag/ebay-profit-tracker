import { getSalesChannel } from "@/lib/orders/channel";
import { fetchAllLineItemsFromSupabase } from "@/lib/orders/fetch-line-items";
import { resolveLineItemSkuForDisplay } from "@/lib/orders/line-item-sku";
import {
  buildProductCatalog,
  getLineItemUnitCost,
} from "@/lib/products/costs";
import {
  markupRate,
  markupStatus,
  TARGET_MARKUP_RATE,
  type MarkupStatus,
} from "@/lib/products/markup";
import { getProductCatalog } from "@/lib/products/store";
import { createSupabaseAdmin } from "@/lib/supabase/client";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import { fetchTemuSkuUnitCostAliases } from "@/lib/temu/link-temu-products";

export type SkuRecentMarkup = {
  sku: string;
  revenue: number;
  productCost: number;
  units: number;
  orderCount: number;
  markupRate: number | null;
  status: MarkupStatus;
};

type Agg = {
  sku: string;
  revenue: number;
  productCost: number;
  units: number;
  orders: Set<number>;
};

/**
 * Aggregate eBay / Temu / Amazon line-item sell vs catalog cost for recent orders.
 * Used to find products that need a price rise to hit the 40% markup target.
 */
export async function getSkuMarkupFromRecentOrders(
  days = 30,
): Promise<SkuRecentMarkup[]> {
  if (!isSupabaseConfigured()) return [];

  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
  const supabase = createSupabaseAdmin();
  const { data: orderRows, error } = await supabase
    .from("orders")
    .select("shopify_id, tags")
    .gte("created_at", since);

  if (error) throw new Error(error.message);
  if (!orderRows?.length) return [];

  const trackedOrderIds = new Set<number>();
  for (const row of orderRows) {
    const channel = getSalesChannel(row.tags);
    if (channel === "eBay" || channel === "Temu" || channel === "Amazon") {
      trackedOrderIds.add(row.shopify_id);
    }
  }
  if (!trackedOrderIds.size) return [];

  const catalogRows = await getProductCatalog();
  const temuAliases = await fetchTemuSkuUnitCostAliases();
  const catalog = buildProductCatalog([
    ...catalogRows,
    ...temuAliases.map((alias) => ({
      sku: alias.temuSku,
      unitCost: alias.unitCost,
      temuSku: alias.temuSku,
    })),
  ]);

  const lineItems = await fetchAllLineItemsFromSupabase();
  const bySku = new Map<string, Agg>();

  for (const item of lineItems) {
    if (!trackedOrderIds.has(item.shopify_order_id)) continue;
    const sku =
      resolveLineItemSkuForDisplay(item.sku, item.title, item.temu_sku)?.trim() ||
      "";
    if (!sku) continue;
    const unitCost = getLineItemUnitCost(
      item.sku,
      catalog,
      item.title,
      item.temu_sku,
    );
    if (unitCost == null || unitCost <= 0) continue;

    const qty = item.quantity || 0;
    if (qty <= 0) continue;
    const lineSell = Number(item.price) * qty;
    if (!Number.isFinite(lineSell) || lineSell < 0) continue;

    const key = sku.toLowerCase();
    const current = bySku.get(key) ?? {
      sku,
      revenue: 0,
      productCost: 0,
      units: 0,
      orders: new Set<number>(),
    };
    current.revenue += lineSell;
    current.productCost += unitCost * qty;
    current.units += qty;
    current.orders.add(item.shopify_order_id);
    bySku.set(key, current);
  }

  return [...bySku.values()]
    .map((agg) => {
      const rate = markupRate(agg.revenue, agg.productCost);
      return {
        sku: agg.sku,
        revenue: Math.round(agg.revenue * 100) / 100,
        productCost: Math.round(agg.productCost * 100) / 100,
        units: agg.units,
        orderCount: agg.orders.size,
        markupRate: rate,
        status: markupStatus(rate, TARGET_MARKUP_RATE),
      };
    })
    .sort((a, b) => {
      if (a.status === "below" && b.status !== "below") return -1;
      if (b.status === "below" && a.status !== "below") return 1;
      return (a.markupRate ?? 99) - (b.markupRate ?? 99);
    });
}

export async function getSkusSoldBelowMarkupTarget(
  days = 30,
): Promise<Set<string>> {
  const rows = await getSkuMarkupFromRecentOrders(days);
  return new Set(
    rows
      .filter((row) => row.status === "below")
      .map((row) => row.sku.trim().toLowerCase()),
  );
}
