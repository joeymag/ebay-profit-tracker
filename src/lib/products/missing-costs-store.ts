import { fetchAllLineItemsFromSupabase } from "@/lib/orders/fetch-line-items";
import {
  buildMissingCostRows,
  previewMissingCostSave,
  type MissingCostListingInput,
  type MissingCostOrderInput,
  type MissingCostProductInput,
  type MissingCostRow,
  type SavePreview,
  type TemuSkuAlias,
} from "@/lib/products/missing-costs";
import { createSupabaseAdmin } from "@/lib/supabase/client";
import { isSupabaseConfigured } from "@/lib/supabase/config";

const PAGE_SIZE = 1000;

type ProductRow = {
  sku: string;
  title: string;
  unit_cost: number | null;
  default_postage: number | null;
  temu_sku: string | null;
  shopify_product_id: number | null;
  supplier_code?: string | null;
};

type OrderRow = {
  shopify_id: number;
  created_at: string;
  cancelled_at: string | null;
  financial_status: string;
  tags: string | null;
  product_cost: number | null;
  product_cost_manual: boolean | null;
  shipping_label_cost: number | null;
  shipping_label_gid?: string | null;
  fulfillment_status?: string | null;
  tracking_numbers?: string[] | null;
  shipment_status?: string | null;
  revenue: number;
  refund_amount: number | null;
  ebay_fee_rate: number | null;
  ebay_ads_fee_rate: number | null;
  ebay_fees_actual: number | null;
  ebay_ads_fee_actual: number | null;
  amazon_fees_actual: number | null;
  amazon_fees_deferred?: number | null;
  amazon_label_cost?: number | null;
  amazon_label_status?: string | null;
  amazon_postage_source?: string | null;
  amazon_fba?: boolean | null;
  temu_fees_actual: number | null;
  temu_adjustment_actual: number | null;
  ebay_order_id: string | null;
};

export type MissingCostsCatalog = {
  products: MissingCostProductInput[];
  catalogProducts: Array<{
    sku: string;
    unitCost: number | null;
    defaultPostage: number | null;
    temuSku: string | null;
  }>;
  aliases: TemuSkuAlias[];
  orders: MissingCostOrderInput[];
  listings: MissingCostListingInput[];
  ebayListingsLoaded: boolean;
  amazonListingsLoaded: boolean;
  supplierCodeAvailable: boolean;
};

async function fetchAllProducts(): Promise<{
  rows: ProductRow[];
  supplierCodeAvailable: boolean;
}> {
  const supabase = createSupabaseAdmin();
  const rows: ProductRow[] = [];
  let supplierCodeAvailable = true;
  let offset = 0;
  let select =
    "sku, title, unit_cost, default_postage, temu_sku, shopify_product_id, supplier_code";

  while (true) {
    const { data, error } = await supabase
      .from("products")
      .select(select)
      .range(offset, offset + PAGE_SIZE - 1);

    if (error) {
      if (supplierCodeAvailable && /supplier_code/i.test(error.message)) {
        supplierCodeAvailable = false;
        select =
          "sku, title, unit_cost, default_postage, temu_sku, shopify_product_id";
        offset = 0;
        rows.length = 0;
        continue;
      }
      throw new Error(error.message);
    }

    const batch = (data ?? []) as unknown as ProductRow[];
    rows.push(...batch);
    if (batch.length < PAGE_SIZE) {
      break;
    }
    offset += PAGE_SIZE;
  }

  return { rows, supplierCodeAvailable };
}

async function fetchOrdersSince(sinceIso: string): Promise<OrderRow[]> {
  const supabase = createSupabaseAdmin();
  const rows: OrderRow[] = [];
  let offset = 0;

  while (true) {
    const { data, error } = await supabase
      .from("orders")
      .select(
        "shopify_id, created_at, cancelled_at, financial_status, fulfillment_status, tags, product_cost, product_cost_manual, shipping_label_cost, shipping_label_gid, tracking_numbers, shipment_status, revenue, refund_amount, ebay_fee_rate, ebay_ads_fee_rate, ebay_fees_actual, ebay_ads_fee_actual, amazon_fees_actual, temu_fees_actual, temu_adjustment_actual, ebay_order_id",
      )
      .gte("created_at", sinceIso)
      .range(offset, offset + PAGE_SIZE - 1);

    if (error) {
      throw new Error(error.message);
    }

    const batch = (data ?? []) as OrderRow[];
    rows.push(...batch);
    if (batch.length < PAGE_SIZE) {
      break;
    }
    offset += PAGE_SIZE;
  }

  return rows;
}

async function fetchEbayListings(): Promise<{
  listings: MissingCostListingInput[];
  loaded: boolean;
}> {
  const supabase = createSupabaseAdmin();
  const listings: MissingCostListingInput[] = [];
  let offset = 0;

  while (true) {
    const { data, error } = await supabase
      .from("ebay_live_listings")
      .select("sku, title, status")
      .range(offset, offset + PAGE_SIZE - 1);

    if (error) {
      return { listings: [], loaded: false };
    }

    const batch = data ?? [];
    for (const row of batch) {
      listings.push({
        sku: row.sku,
        title: row.title,
        status: row.status,
        channel: "eBay",
      });
    }
    if (batch.length < PAGE_SIZE) {
      break;
    }
    offset += PAGE_SIZE;
  }

  return { listings, loaded: true };
}

async function fetchAmazonListings(): Promise<{
  listings: MissingCostListingInput[];
  loaded: boolean;
}> {
  const supabase = createSupabaseAdmin();
  const listings: MissingCostListingInput[] = [];
  let offset = 0;

  while (true) {
    const { data, error } = await supabase
      .from("amazon_listings")
      .select("sku, title, status, quantity")
      .range(offset, offset + PAGE_SIZE - 1);

    if (error) {
      return { listings: [], loaded: false };
    }

    const batch = data ?? [];
    for (const row of batch) {
      listings.push({
        sku: row.sku,
        title: row.title,
        status: row.status,
        quantity: row.quantity,
        channel: "Amazon",
      });
    }
    if (batch.length < PAGE_SIZE) {
      break;
    }
    offset += PAGE_SIZE;
  }

  return { listings, loaded: true };
}

function aliasesFromLines(
  lines: Array<{ sku: string | null; temu_sku: string | null }>,
): TemuSkuAlias[] {
  const aliases = new Map<string, TemuSkuAlias>();
  for (const line of lines) {
    const catalogSku = line.sku?.trim();
    const temuSku = line.temu_sku?.trim();
    if (!catalogSku || !temuSku || catalogSku === temuSku) {
      continue;
    }
    const key = `${catalogSku.toUpperCase()}::${temuSku.toUpperCase()}`;
    if (!aliases.has(key)) {
      aliases.set(key, { catalogSku, temuSku });
    }
  }
  return [...aliases.values()];
}

function toOrderInputs(
  orders: OrderRow[],
  lines: Array<{
    shopify_order_id: number;
    title: string;
    quantity: number;
    sku: string | null;
    temu_sku: string | null;
  }>,
): MissingCostOrderInput[] {
  const linesByOrder = new Map<number, MissingCostOrderInput["lineItems"]>();
  for (const line of lines) {
    const list = linesByOrder.get(line.shopify_order_id) ?? [];
    list.push({
      shopifyOrderId: line.shopify_order_id,
      title: line.title,
      quantity: line.quantity,
      sku: line.sku,
      temuSku: line.temu_sku,
    });
    linesByOrder.set(line.shopify_order_id, list);
  }

  return orders.map((order) => ({
    shopifyId: order.shopify_id,
    createdAt: order.created_at,
    cancelledAt: order.cancelled_at,
    financialStatus: order.financial_status,
    tags: order.tags,
    productCost: order.product_cost != null ? Number(order.product_cost) : null,
    productCostManual: order.product_cost_manual ?? false,
    shippingLabelCost:
      order.shipping_label_cost != null ? Number(order.shipping_label_cost) : null,
    shippingLabelGid: order.shipping_label_gid ?? null,
    fulfillmentStatus: order.fulfillment_status ?? null,
    trackingNumbers: order.tracking_numbers ?? [],
    shipmentStatus: order.shipment_status ?? null,
    revenue: Number(order.revenue),
    refundAmount: order.refund_amount != null ? Number(order.refund_amount) : 0,
    ebayFeeRate: order.ebay_fee_rate != null ? Number(order.ebay_fee_rate) : null,
    ebayAdsFeeRate:
      order.ebay_ads_fee_rate != null ? Number(order.ebay_ads_fee_rate) : null,
    ebayFeesActual:
      order.ebay_fees_actual != null ? Number(order.ebay_fees_actual) : null,
    ebayAdsFeeActual:
      order.ebay_ads_fee_actual != null ? Number(order.ebay_ads_fee_actual) : null,
    amazonFeesActual:
      order.amazon_fees_actual != null ? Number(order.amazon_fees_actual) : null,
    temuFeesActual:
      order.temu_fees_actual != null ? Number(order.temu_fees_actual) : null,
    temuAdjustmentActual:
      order.temu_adjustment_actual != null
        ? Number(order.temu_adjustment_actual)
        : null,
    ebayOrderId: order.ebay_order_id,
    lineItems: linesByOrder.get(order.shopify_id) ?? [],
  }));
}

export async function loadMissingCostsCatalog(options?: {
  ordersSinceIso?: string;
}): Promise<MissingCostsCatalog> {
  if (!isSupabaseConfigured()) {
    return {
      products: [],
      catalogProducts: [],
      aliases: [],
      orders: [],
      listings: [],
      ebayListingsLoaded: false,
      amazonListingsLoaded: false,
      supplierCodeAvailable: false,
    };
  }

  const sinceIso =
    options?.ordersSinceIso ??
    new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString();

  const [{ rows: productRows, supplierCodeAvailable }, orders, lineItems, ebay, amazon] =
    await Promise.all([
      fetchAllProducts(),
      fetchOrdersSince(sinceIso),
      fetchAllLineItemsFromSupabase(),
      fetchEbayListings(),
      fetchAmazonListings(),
    ]);

  const orderIds = new Set(orders.map((order) => order.shopify_id));
  const relevantLines = lineItems.filter((line) =>
    orderIds.has(line.shopify_order_id),
  );

  const products: MissingCostProductInput[] = productRows.map((row) => ({
    sku: row.sku,
    title: row.title,
    unitCost: row.unit_cost != null ? Number(row.unit_cost) : null,
    temuSku: row.temu_sku,
    shopifyProductId: row.shopify_product_id,
    supplierCode: supplierCodeAvailable ? (row.supplier_code ?? null) : null,
  }));

  return {
    products,
    catalogProducts: productRows.map((row) => ({
      sku: row.sku,
      unitCost: row.unit_cost != null ? Number(row.unit_cost) : null,
      defaultPostage:
        row.default_postage != null ? Number(row.default_postage) : null,
      temuSku: row.temu_sku,
    })),
    aliases: aliasesFromLines(lineItems),
    orders: toOrderInputs(orders, relevantLines),
    listings: [...ebay.listings, ...amazon.listings],
    ebayListingsLoaded: ebay.loaded,
    amazonListingsLoaded: amazon.loaded,
    supplierCodeAvailable,
  };
}

export async function listMissingCostRows(): Promise<{
  rows: MissingCostRow[];
  supplierCodeAvailable: boolean;
}> {
  const catalog = await loadMissingCostsCatalog();
  return {
    rows: buildMissingCostRows({
      products: catalog.products,
      orders: catalog.orders,
      aliases: catalog.aliases,
      listings: catalog.listings,
      ebayListingsLoaded: catalog.ebayListingsLoaded,
      amazonListingsLoaded: catalog.amazonListingsLoaded,
    }),
    supplierCodeAvailable: catalog.supplierCodeAvailable,
  };
}

export async function previewSaveForSku(
  sku: string,
  unitCost: number,
): Promise<SavePreview> {
  const catalog = await loadMissingCostsCatalog({
    ordersSinceIso: "2026-06-26T23:00:00.000Z",
  });
  return previewMissingCostSave({
    productSku: sku,
    unitCost,
    products: catalog.catalogProducts,
    aliases: catalog.aliases,
    orders: catalog.orders,
  });
}
