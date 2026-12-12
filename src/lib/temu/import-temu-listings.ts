import { createSupabaseAdmin } from "@/lib/supabase/client";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import type { Database } from "@/lib/supabase/database.types";
import { fetchTemuGoodsSkus, type TemuGoodsSku } from "@/lib/temu/goods-list";
import { getStoredTemuCredentials } from "@/lib/temu/token-store";

type ProductInsert = Database["public"]["Tables"]["products"]["Insert"];

type CatalogRow = {
  sku: string;
  title: string;
  unit_cost: number | null;
  default_postage: number | null;
  image_url: string | null;
  shopify_product_id: number | null;
  temu_sku: string | null;
  temu_price: number | null;
  temu_price_currency: string | null;
};

export type ImportTemuListingsResult = {
  ok: true;
  imported: number;
  updated: number;
  withPrice: number;
  temuListings: number;
  skipped: boolean;
  skipReason?: string;
};

const PAGE_SIZE = 1000;
const UPSERT_BATCH_SIZE = 200;

function sellerCode(goods: TemuGoodsSku): string | null {
  return (
    goods.outSkuSn?.trim() ||
    goods.barcode?.trim() ||
    goods.outGoodsSn?.trim() ||
    null
  );
}

function listingTitle(goods: TemuGoodsSku): string {
  const name = goods.goodsName?.trim() || sellerCode(goods) || goods.skuId;
  const spec = goods.specName?.trim();
  if (spec && !name.toLowerCase().includes(spec.toLowerCase())) {
    return `${name} (${spec})`;
  }
  return name;
}

function marketplaceSku(goods: TemuGoodsSku): string | null {
  if (!goods.marketplaceSku) return null;
  const skuId = goods.skuId.trim();
  if (!skuId || skuId.startsWith("out:")) return null;
  return skuId;
}

async function fetchCatalog(): Promise<CatalogRow[]> {
  const supabase = createSupabaseAdmin();
  const rows: CatalogRow[] = [];
  let offset = 0;

  while (true) {
    const { data, error } = await supabase
      .from("products")
      .select(
        "sku, title, unit_cost, default_postage, image_url, shopify_product_id, temu_sku, temu_price, temu_price_currency",
      )
      .range(offset, offset + PAGE_SIZE - 1);
    if (error) throw new Error(error.message);
    const batch = (data ?? []) as CatalogRow[];
    rows.push(...batch);
    if (batch.length < PAGE_SIZE) break;
    offset += PAGE_SIZE;
  }

  return rows;
}

/**
 * Pull Temu listings into the product catalog and store each selling price.
 * A listing is matched to an existing product by stock code, then by Temu SKU.
 * Listings with no Shopify product are added so their price can be mapped.
 */
export async function importTemuListingsIntoCatalog(): Promise<ImportTemuListingsResult> {
  if (!isSupabaseConfigured()) {
    return {
      ok: true,
      imported: 0,
      updated: 0,
      withPrice: 0,
      temuListings: 0,
      skipped: true,
      skipReason: "Supabase is not configured.",
    };
  }

  const credentials = await getStoredTemuCredentials();
  if (!credentials) {
    return {
      ok: true,
      imported: 0,
      updated: 0,
      withPrice: 0,
      temuListings: 0,
      skipped: true,
      skipReason: "Temu is not connected.",
    };
  }

  const listings = (
    await fetchTemuGoodsSkus(credentials, {
      maxPages: 40,
      goodsStatusFilterType: 1,
    })
  ).filter((goods) => !goods.skuId.startsWith("out:"));

  const rows = await fetchCatalog();
  const bySku = new Map(rows.map((row) => [row.sku.trim().toLowerCase(), row]));
  const byTemu = new Map<string, CatalogRow>();
  for (const row of rows) {
    const temu = row.temu_sku?.trim();
    if (temu && !byTemu.has(temu)) byTemu.set(temu, row);
  }

  const now = new Date().toISOString();
  const writes = new Map<string, ProductInsert>();
  const updatedSkus = new Set<string>();
  let imported = 0;
  let withPrice = 0;

  function remember(row: CatalogRow) {
    bySku.set(row.sku.trim().toLowerCase(), row);
    const temu = row.temu_sku?.trim();
    if (temu && !byTemu.has(temu)) byTemu.set(temu, row);
  }

  for (const goods of listings) {
    const code = sellerCode(goods);
    const temuSku = marketplaceSku(goods);
    const sellerOwner = code ? bySku.get(code.toLowerCase()) : undefined;
    const temuOwner = temuSku ? byTemu.get(temuSku) : undefined;
    const owner = sellerOwner ?? temuOwner ?? null;

    if (goods.price != null) withPrice += 1;

    if (owner) {
      const temuTakenByOther =
        Boolean(temuSku) &&
        byTemu.has(temuSku!) &&
        byTemu.get(temuSku!)!.sku !== owner.sku;
      const nextTemu =
        owner.temu_sku?.trim() ||
        (temuSku && !temuTakenByOther ? temuSku : null);
      const nextPrice = goods.price ?? owner.temu_price;
      const row: ProductInsert = {
        sku: owner.sku,
        title: owner.title,
        unit_cost: owner.unit_cost,
        default_postage: owner.default_postage,
        image_url: owner.image_url || goods.imageUrl,
        shopify_product_id: owner.shopify_product_id,
        temu_sku: nextTemu,
        temu_price: nextPrice,
        temu_price_currency: goods.currency ?? owner.temu_price_currency,
        updated_at: now,
      };
      writes.set(owner.sku, row);
      updatedSkus.add(owner.sku);
      owner.temu_sku = nextTemu;
      owner.temu_price = nextPrice;
      owner.image_url = row.image_url ?? null;
      if (nextTemu) byTemu.set(nextTemu, owner);
      continue;
    }

    let catalogSku = code || (temuSku ? `TEMU:${temuSku}` : goods.skuId);
    if (bySku.has(catalogSku.toLowerCase())) {
      catalogSku = temuSku ? `TEMU:${temuSku}` : `TEMU:${goods.goodsId ?? goods.skuId}`;
    }
    if (bySku.has(catalogSku.toLowerCase())) continue;

    const created: CatalogRow = {
      sku: catalogSku,
      title: listingTitle(goods),
      unit_cost: null,
      default_postage: null,
      image_url: goods.imageUrl,
      shopify_product_id: null,
      temu_sku: temuSku,
      temu_price: goods.price,
      temu_price_currency: goods.currency,
    };
    writes.set(catalogSku, { ...created, updated_at: now });
    remember(created);
    imported += 1;
  }

  const supabase = createSupabaseAdmin();
  const payload = [...writes.values()];
  for (let i = 0; i < payload.length; i += UPSERT_BATCH_SIZE) {
    const batch = payload.slice(i, i + UPSERT_BATCH_SIZE);
    const { error } = await supabase
      .from("products")
      .upsert(batch, { onConflict: "sku" });
    if (error) throw new Error(error.message);
  }

  return {
    ok: true,
    imported,
    updated: updatedSkus.size,
    withPrice,
    temuListings: listings.length,
    skipped: false,
  };
}
