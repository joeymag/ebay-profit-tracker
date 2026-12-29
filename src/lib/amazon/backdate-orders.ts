import {
  fetchAmazonOrderItems,
  listAmazonOrdersInRange,
  type AmazonHistoricalOrder,
  type AmazonHistoricalOrderItem,
} from "@/lib/amazon/list-historical-orders";
import {
  normalizeAmazonOrderId,
  parseAmazonOrderIdFromTags,
} from "@/lib/amazon/order-id";
import { parseAmazonOrderIdFromNoteAttributes } from "@/lib/shopify/amazon-order-id";
import { shopifyAdminFetch } from "@/lib/shopify/client";
import { applyProductCostsToOrders } from "@/lib/orders/apply-product-costs";
import type { StoredLineItem, StoredOrder } from "@/lib/orders/types";
import { createSupabaseAdmin } from "@/lib/supabase/client";
import { isSupabaseConfigured } from "@/lib/supabase/config";

const SKIP_STATUSES = new Set(["CANCELED", "CANCELLED"]);
const SYNTHETIC_ID_BASE = 8_100_000_000_000_000;
const SYNTHETIC_ID_SPAN = 100_000_000_000_000;

export type AmazonBackdateResult = {
  apiOrders: number;
  apiEarliest: string | null;
  apiLatest: string | null;
  alreadyInApp: number;
  recoveredShopifyIds: number;
  inserted: number;
  skippedExisting: number;
  skippedCancelled: number;
  skippedDuplicateInBatch: number;
  mismatches: Array<{
    amazonOrderId: string;
    field: string;
    appValue: string;
    apiValue: string;
  }>;
  errors: string[];
};

type ExistingOrderRow = {
  shopify_id: number;
  created_at: string;
  tags: string | null;
  amazon_order_id: string | null;
  revenue: number | string;
  financial_status: string;
};

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function money(value: number): number {
  return Math.round(value * 100) / 100;
}

export function amazonBackdateShopifyId(amazonOrderId: string): number {
  let hash = 2166136261;
  for (let i = 0; i < amazonOrderId.length; i += 1) {
    hash ^= amazonOrderId.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const positive = hash >>> 0;
  return SYNTHETIC_ID_BASE + (positive % SYNTHETIC_ID_SPAN);
}

async function loadExistingOrders(): Promise<ExistingOrderRow[]> {
  const supabase = createSupabaseAdmin();
  const rows: ExistingOrderRow[] = [];
  const pageSize = 1000;

  for (let from = 0; from < 20000; from += pageSize) {
    const { data, error } = await supabase
      .from("orders")
      .select(
        "shopify_id, created_at, tags, amazon_order_id, revenue, financial_status",
      )
      .order("shopify_id", { ascending: true })
      .range(from, from + pageSize - 1);
    if (error) throw new Error(error.message);
    const page = (data ?? []) as ExistingOrderRow[];
    rows.push(...page);
    if (page.length < pageSize) break;
  }

  return rows;
}

function indexExistingAmazonIds(rows: ExistingOrderRow[]) {
  const byAmazonId = new Map<string, ExistingOrderRow[]>();
  const shopifyIds = new Set<number>();

  for (const row of rows) {
    shopifyIds.add(row.shopify_id);
    const amazonOrderId =
      normalizeAmazonOrderId(row.amazon_order_id) ??
      parseAmazonOrderIdFromTags(row.tags);
    if (!amazonOrderId) continue;
    const list = byAmazonId.get(amazonOrderId) ?? [];
    list.push(row);
    byAmazonId.set(amazonOrderId, list);
  }

  return { byAmazonId, shopifyIds };
}

async function recoverMissingShopifyAmazonIds(
  rows: ExistingOrderRow[],
): Promise<Map<number, string>> {
  const recovered = new Map<number, string>();

  for (const row of rows) {
    if (normalizeAmazonOrderId(row.amazon_order_id)) continue;
    const tags = row.tags?.toLowerCase() ?? "";
    if (!tags.includes("amazon")) continue;

    const fromTags = parseAmazonOrderIdFromTags(row.tags);
    if (fromTags) {
      recovered.set(row.shopify_id, fromTags);
      continue;
    }

    try {
      const data = await shopifyAdminFetch<{
        order?: {
          tags?: string;
          note?: string | null;
          note_attributes?: Array<{ name: string; value: string }>;
        };
      }>(`/orders/${row.shopify_id}.json`);
      const amazonOrderId =
        parseAmazonOrderIdFromNoteAttributes(data.order?.note_attributes) ??
        parseAmazonOrderIdFromTags(data.order?.tags) ??
        data.order?.note?.match(/\d{3}-\d{7}-\d{7}/)?.[0] ??
        null;
      if (amazonOrderId) recovered.set(row.shopify_id, amazonOrderId);
      await sleep(200);
    } catch {
      // Keep going; unmatched Shopify rows still block inserts by later matching.
    }
  }

  return recovered;
}

function uniqueSyntheticId(
  amazonOrderId: string,
  usedShopifyIds: Set<number>,
): number {
  let candidate = amazonBackdateShopifyId(amazonOrderId);
  while (usedShopifyIds.has(candidate)) {
    candidate += 1;
    if (candidate >= SYNTHETIC_ID_BASE + SYNTHETIC_ID_SPAN) {
      candidate = SYNTHETIC_ID_BASE;
    }
  }
  usedShopifyIds.add(candidate);
  return candidate;
}

function toStoredOrder(
  order: AmazonHistoricalOrder,
  items: AmazonHistoricalOrderItem[],
  shopifyId: number,
): StoredOrder {
  const shippingCharged = money(
    items.reduce((sum, item) => sum + item.shippingPrice, 0),
  );
  const subtotal = money(items.reduce((sum, item) => sum + item.itemPrice, 0));
  const tax = money(items.reduce((sum, item) => sum + item.tax, 0));
  const revenue = money(order.orderTotal || subtotal + shippingCharged);
  const shipped = order.orderStatus.toUpperCase() === "SHIPPED";
  const lineItems: StoredLineItem[] = items.map((item, index) => ({
    id: index + 1,
    title: item.title,
    quantity: item.quantity,
    sku: item.sku,
    temuSku: null,
    price: money(item.quantity > 0 ? item.itemPrice / item.quantity : item.itemPrice),
    productId: null,
    variantId: null,
    imageUrl: null,
    unitCost: null,
  }));

  return {
    shopifyId,
    orderNumber: order.amazonOrderId,
    createdAt: order.purchaseDate,
    cancelledAt: null,
    financialStatus: "paid",
    fulfillmentStatus: shipped ? "fulfilled" : null,
    tags: `Amazon, amazon-order-${order.amazonOrderId}`,
    buyerName: order.buyerName,
    ebayUsername: null,
    ebayOrderId: null,
    amazonOrderId: order.amazonOrderId,
    temuOrderId: null,
    amazonDeliverByAt: null,
    ebayDeliverByAt: null,
    shippingAddress: null,
    latitude: null,
    longitude: null,
    geocodeRegion: null,
    geocodedAt: null,
    currency: order.currency || "GBP",
    revenue,
    refundAmount: 0,
    refundedAt: null,
    subtotal: subtotal || revenue,
    tax,
    shippingCharged,
    shippingLabelCost: null,
    shippingLabelGid: null,
    ebayFeeRate: null,
    ebayAdsFeeRate: null,
    ebayFeesActual: null,
    ebayAdsFeeActual: null,
    ebayFeesSyncedAt: null,
    amazonFeesActual: null,
    amazonAdsFeeActual: null,
    amazonFeesSyncedAt: null,
    temuFeesActual: null,
    temuAdjustmentActual: null,
    temuFeesSyncedAt: null,
    productCost: null,
    productCostManual: false,
    shippingService: null,
    shippingCarrier: null,
    trackingNumbers: [],
    trackingUrl: null,
    shipmentStatus: shipped ? "delivered" : null,
    deliveredAt: null,
    itemCount: items.reduce((sum, item) => sum + item.quantity, 0),
    platformFee: null,
    cost: null,
    profit: null,
    lineItems,
  };
}

export async function backdateAmazonOrders(options?: {
  dryRun?: boolean;
}): Promise<AmazonBackdateResult> {
  if (!isSupabaseConfigured()) {
    throw new Error("Supabase is not configured.");
  }

  const dryRun = options?.dryRun ?? false;
  const result: AmazonBackdateResult = {
    apiOrders: 0,
    apiEarliest: null,
    apiLatest: null,
    alreadyInApp: 0,
    recoveredShopifyIds: 0,
    inserted: 0,
    skippedExisting: 0,
    skippedCancelled: 0,
    skippedDuplicateInBatch: 0,
    mismatches: [],
    errors: [],
  };

  const apiOrders = await listAmazonOrdersInRange();
  result.apiOrders = apiOrders.length;
  result.apiEarliest = apiOrders[0]?.purchaseDate ?? null;
  result.apiLatest = apiOrders[apiOrders.length - 1]?.purchaseDate ?? null;

  const existingRows = await loadExistingOrders();
  const recovered = await recoverMissingShopifyAmazonIds(existingRows);
  result.recoveredShopifyIds = recovered.size;

  const idsAlreadyStored = new Set(
    existingRows
      .map((row) => normalizeAmazonOrderId(row.amazon_order_id))
      .filter((id): id is string => Boolean(id)),
  );

  for (const [shopifyId, amazonOrderId] of recovered) {
    const row = existingRows.find((item) => item.shopify_id === shopifyId);
    if (row) row.amazon_order_id = amazonOrderId;
    if (idsAlreadyStored.has(amazonOrderId)) {
      // Keep the existing matched row intact. Do not stamp a second copy.
      continue;
    }
    idsAlreadyStored.add(amazonOrderId);
    if (dryRun) continue;
    const supabase = createSupabaseAdmin();
    const { error } = await supabase
      .from("orders")
      .update({ amazon_order_id: amazonOrderId })
      .eq("shopify_id", shopifyId)
      .is("amazon_order_id", null);
    if (error) {
      result.errors.push(`Could not attach Amazon ID to Shopify ${shopifyId}.`);
    }
  }

  const { byAmazonId, shopifyIds } = indexExistingAmazonIds(existingRows);
  const seenBatch = new Set<string>();
  const toInsert: StoredOrder[] = [];

  for (const order of apiOrders) {
    if (seenBatch.has(order.amazonOrderId)) {
      result.skippedDuplicateInBatch += 1;
      continue;
    }
    seenBatch.add(order.amazonOrderId);

    if (SKIP_STATUSES.has(order.orderStatus.toUpperCase())) {
      result.skippedCancelled += 1;
      continue;
    }

    const existing = byAmazonId.get(order.amazonOrderId) ?? [];
    if (existing.length > 0) {
      result.alreadyInApp += 1;
      result.skippedExisting += 1;
      const current = existing[0]!;
      const apiDate = order.purchaseDate.slice(0, 10);
      const appDate = current.created_at.slice(0, 10);
      if (apiDate !== appDate) {
        result.mismatches.push({
          amazonOrderId: order.amazonOrderId,
          field: "created_at",
          appValue: current.created_at,
          apiValue: order.purchaseDate,
        });
      }
      const appRevenue = Number(current.revenue);
      if (
        Number.isFinite(appRevenue) &&
        Math.abs(appRevenue - order.orderTotal) > 0.05
      ) {
        result.mismatches.push({
          amazonOrderId: order.amazonOrderId,
          field: "revenue",
          appValue: String(appRevenue),
          apiValue: String(order.orderTotal),
        });
      }
      continue;
    }

    try {
      await sleep(600);
      const items = await fetchAmazonOrderItems(order.amazonOrderId);
      if (items.length === 0) {
        result.errors.push(`Amazon ${order.amazonOrderId} had no order items.`);
        continue;
      }
      const shopifyId = uniqueSyntheticId(order.amazonOrderId, shopifyIds);
      toInsert.push(toStoredOrder(order, items, shopifyId));
      byAmazonId.set(order.amazonOrderId, [
        {
          shopify_id: shopifyId,
          created_at: order.purchaseDate,
          tags: `Amazon, amazon-order-${order.amazonOrderId}`,
          amazon_order_id: order.amazonOrderId,
          revenue: order.orderTotal,
          financial_status: "paid",
        },
      ]);
    } catch (error) {
      result.errors.push(
        `Amazon ${order.amazonOrderId}: ${
          error instanceof Error ? error.message : "item lookup failed"
        }`,
      );
    }
  }

  if (dryRun) {
    result.inserted = toInsert.length;
    return result;
  }

  const supabase = createSupabaseAdmin();
  let withCosts = toInsert;
  try {
    withCosts = await applyProductCostsToOrders(toInsert);
  } catch (error) {
    result.errors.push(
      error instanceof Error
        ? `Product costs were not applied: ${error.message}`
        : "Product costs were not applied.",
    );
  }
  const syncedAt = new Date().toISOString();

  for (const order of withCosts) {
    const { data: clash, error: clashError } = await supabase
      .from("orders")
      .select("shopify_id")
      .eq("amazon_order_id", order.amazonOrderId ?? "")
      .limit(1);
    if (clashError) {
      result.errors.push(clashError.message);
      continue;
    }
    if (clash && clash.length > 0) {
      result.skippedExisting += 1;
      continue;
    }

    const { error: orderError } = await supabase.from("orders").insert({
      shopify_id: order.shopifyId,
      order_number: order.orderNumber,
      created_at: order.createdAt,
      cancelled_at: null,
      financial_status: order.financialStatus,
      fulfillment_status: order.fulfillmentStatus,
      tags: order.tags,
      buyer_name: order.buyerName,
      amazon_order_id: order.amazonOrderId,
      currency: order.currency,
      revenue: order.revenue,
      refund_amount: 0,
      subtotal: order.subtotal,
      tax: order.tax,
      shipping_charged: order.shippingCharged,
      product_cost: order.productCost,
      product_cost_manual: false,
      item_count: order.itemCount,
      cost: order.cost,
      profit: order.profit,
      tracking_numbers: [],
      shipment_status: order.shipmentStatus,
      synced_at: syncedAt,
    });

    if (orderError) {
      if (/duplicate|unique/i.test(orderError.message)) {
        result.skippedExisting += 1;
        continue;
      }
      result.errors.push(
        `Amazon ${order.amazonOrderId}: ${orderError.message}`,
      );
      continue;
    }

    if (order.lineItems.length > 0) {
      const { error: itemsError } = await supabase.from("order_line_items").insert(
        order.lineItems.map((item) => ({
          shopify_line_item_id: item.id,
          shopify_order_id: order.shopifyId,
          title: item.title,
          quantity: item.quantity,
          sku: item.sku,
          price: item.price,
        })),
      );
      if (itemsError) {
        result.errors.push(
          `Amazon ${order.amazonOrderId} items: ${itemsError.message}`,
        );
      }
    }

    result.inserted += 1;
  }

  return result;
}
