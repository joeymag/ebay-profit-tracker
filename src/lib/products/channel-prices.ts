import { createSupabaseAdmin } from "@/lib/supabase/client";
import { isSupabaseConfigured } from "@/lib/supabase/config";

export type ChannelPriceMaps = {
  ebayBySku: Map<string, number>;
  amazonBySku: Map<string, number>;
};

const PAGE_SIZE = 1000;

function setPrice(map: Map<string, number>, sku: string | null | undefined, price: number | null) {
  const key = sku?.trim().toLowerCase();
  if (!key || price == null || !Number.isFinite(price) || price < 0) {
    return;
  }
  // Keep the first / existing price; do not overwrite with a worse blank.
  if (!map.has(key)) {
    map.set(key, price);
  }
}

/**
 * Latest known selling prices by SKU from synced marketplace listing tables.
 */
export async function getChannelSellPricesBySku(): Promise<ChannelPriceMaps> {
  const ebayBySku = new Map<string, number>();
  const amazonBySku = new Map<string, number>();

  if (!isSupabaseConfigured()) {
    return { ebayBySku, amazonBySku };
  }

  const supabase = createSupabaseAdmin();

  for (let offset = 0; ; offset += PAGE_SIZE) {
    const { data, error } = await supabase
      .from("ebay_live_listings")
      .select("sku, price")
      .not("price", "is", null)
      .range(offset, offset + PAGE_SIZE - 1);
    if (error) throw new Error(error.message);
    const batch = data ?? [];
    for (const row of batch) {
      setPrice(ebayBySku, row.sku, row.price == null ? null : Number(row.price));
    }
    if (batch.length < PAGE_SIZE) break;
  }

  for (let offset = 0; ; offset += PAGE_SIZE) {
    const { data, error } = await supabase
      .from("amazon_listings")
      .select("sku, price")
      .not("price", "is", null)
      .range(offset, offset + PAGE_SIZE - 1);
    if (error) throw new Error(error.message);
    const batch = data ?? [];
    for (const row of batch) {
      setPrice(
        amazonBySku,
        row.sku,
        row.price == null ? null : Number(row.price),
      );
    }
    if (batch.length < PAGE_SIZE) break;
  }

  return { ebayBySku, amazonBySku };
}
