import {
  applyProductCostsToOrder,
  applyProductCostsToOrders,
} from "@/lib/orders/apply-product-costs";
import { fetchAllLineItemsFromSupabase } from "@/lib/orders/fetch-line-items";
import { withComputedFinancials } from "@/lib/orders/financials";
import {
  getDeletedOrderIds,
  markOrderDeleted,
} from "@/lib/orders/deleted-orders";
import {
  applySkuCostDefaultsToOrders,
  buildSkuCostDefaultsFromOrders,
  type SkuDefaultSourceOrder,
} from "@/lib/orders/sku-cost-defaults";
import { shippingAddressFingerprint, shippingAddressFromFields, shippingAddressToFields, mergeShippingAddressOnSync } from "@/lib/orders/shipping-address";
import { isAmazonFeesPostageInScope } from "@/lib/orders/amazon-fees-postage-cutoff";
import { readAmazonFinancialFields } from "@/lib/orders/amazon-profit";
import { getSalesChannel } from "@/lib/orders/channel";
import { parseEbayUsernameForOrder } from "@/lib/orders/ebay-buyer";
import { resolveLineItemSkuForDisplay } from "@/lib/orders/line-item-sku";
import { mergeBuyerIdentityOnSync } from "@/lib/shopify/buyer-name";
import type { OrdersDatabase, StoredOrder } from "@/lib/orders/types";
import { createSupabaseAdmin } from "@/lib/supabase/client";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import type { Database } from "@/lib/supabase/database.types";

type OrderRow = Database["public"]["Tables"]["orders"]["Insert"];
type LineItemInsert = Database["public"]["Tables"]["order_line_items"]["Insert"];
type LineItemRow = Database["public"]["Tables"]["order_line_items"]["Row"];

const BATCH_SIZE = 100;
const EXISTING_ORDER_PAGE_SIZE = 1000;
const EXISTING_ORDER_COLUMNS =
  "shopify_id, buyer_name, ebay_username, ebay_order_id, amazon_order_id, temu_order_id, amazon_deliver_by_at, ebay_deliver_by_at, ebay_fees_actual, ebay_ads_fee_actual, ebay_fees_synced_at, amazon_fees_actual, amazon_ads_fee_actual, amazon_fees_synced_at, amazon_fees_deferred, amazon_ads_fee_deferred, amazon_fee_status, amazon_fees_deferred_synced_at, amazon_label_cost, amazon_label_status, amazon_label_synced_at, amazon_postage_source, amazon_fba, temu_fees_actual, temu_adjustment_actual, temu_fees_synced_at, product_cost, product_cost_manual, shipping_label_cost, shipping_label_gid, ebay_fee_rate, ebay_ads_fee_rate, shipping_address1, shipping_address2, shipping_city, shipping_province, shipping_zip, shipping_country, shipping_country_code, shipping_phone, latitude, longitude, geocode_region, geocoded_at, revenue, subtotal, tax, shipping_charged, tags, tracking_numbers, shipping_carrier, financial_status, refund_amount, refunded_at";

async function fetchExistingOrderRows(
  supabase: ReturnType<typeof createSupabaseAdmin>,
) {
  const rows: Array<
    Pick<
      Database["public"]["Tables"]["orders"]["Row"],
      | "shopify_id"
      | "buyer_name"
      | "ebay_username"
      | "ebay_order_id"
      | "amazon_order_id"
      | "temu_order_id"
      | "amazon_deliver_by_at"
      | "ebay_deliver_by_at"
      | "ebay_fees_actual"
      | "ebay_ads_fee_actual"
      | "ebay_fees_synced_at"
      | "amazon_fees_actual"
      | "amazon_ads_fee_actual"
      | "amazon_fees_synced_at"
      | "temu_fees_actual"
      | "temu_adjustment_actual"
      | "temu_fees_synced_at"
      | "product_cost"
      | "product_cost_manual"
      | "shipping_label_cost"
      | "shipping_label_gid"
      | "ebay_fee_rate"
      | "ebay_ads_fee_rate"
      | "shipping_address1"
      | "shipping_address2"
      | "shipping_city"
      | "shipping_province"
      | "shipping_zip"
      | "shipping_country"
      | "shipping_country_code"
      | "shipping_phone"
      | "latitude"
      | "longitude"
      | "geocode_region"
      | "geocoded_at"
      | "revenue"
      | "subtotal"
      | "tax"
      | "shipping_charged"
      | "tags"
      | "tracking_numbers"
      | "shipping_carrier"
      | "financial_status"
      | "refund_amount"
      | "refunded_at"
    >
  > = [];

  for (let from = 0; from < 50000; from += EXISTING_ORDER_PAGE_SIZE) {
    const { data, error } = await supabase
      .from("orders")
      .select(EXISTING_ORDER_COLUMNS as "*")
      .order("shopify_id", { ascending: true })
      .range(from, from + EXISTING_ORDER_PAGE_SIZE - 1);
    if (error) {
      throw new Error(error.message);
    }
    const page = (data ?? []) as typeof rows;
    rows.push(...page);
    if (page.length < EXISTING_ORDER_PAGE_SIZE) break;
  }

  return rows;
}

function orderToRow(order: StoredOrder, syncedAt: string): OrderRow {
  return {
    shopify_id: order.shopifyId,
    order_number: order.orderNumber,
    created_at: order.createdAt,
    cancelled_at: order.cancelledAt,
    financial_status: order.financialStatus,
    fulfillment_status: order.fulfillmentStatus,
    tags: order.tags,
    buyer_name: order.buyerName,
    ebay_username: order.ebayUsername,
    ebay_order_id: order.ebayOrderId,
    amazon_order_id: order.amazonOrderId,
    temu_order_id: order.temuOrderId,
    amazon_deliver_by_at: order.amazonDeliverByAt,
    ebay_deliver_by_at: order.ebayDeliverByAt,
    ...shippingAddressToFields(order.shippingAddress),
    latitude: order.latitude,
    longitude: order.longitude,
    geocode_region: order.geocodeRegion,
    geocoded_at: order.geocodedAt,
    currency: order.currency,
    revenue: order.revenue,
    refund_amount: order.refundAmount ?? 0,
    refunded_at: order.refundedAt ?? null,
    subtotal: order.subtotal,
    tax: order.tax,
    shipping_charged: order.shippingCharged,
    shipping_label_cost: order.shippingLabelCost,
    shipping_label_gid: order.shippingLabelGid,
    ebay_fee_rate: order.ebayFeeRate,
    ebay_ads_fee_rate: order.ebayAdsFeeRate,
    ebay_fees_actual: order.ebayFeesActual,
    ebay_ads_fee_actual: order.ebayAdsFeeActual,
    ebay_fees_synced_at: order.ebayFeesSyncedAt,
    amazon_fees_actual: order.amazonFeesActual,
    amazon_ads_fee_actual: order.amazonAdsFeeActual,
    amazon_fees_synced_at: order.amazonFeesSyncedAt,
    amazon_fees_deferred: order.amazonFeesDeferred ?? null,
    amazon_ads_fee_deferred: order.amazonAdsFeeDeferred ?? null,
    amazon_fee_status: order.amazonFeeStatus ?? null,
    amazon_fees_deferred_synced_at: order.amazonFeesDeferredSyncedAt ?? null,
    amazon_label_cost: order.amazonLabelCost ?? null,
    amazon_label_status: order.amazonLabelStatus ?? null,
    amazon_label_synced_at: order.amazonLabelSyncedAt ?? null,
    amazon_postage_source: order.amazonPostageSource ?? null,
    amazon_fba: order.amazonFba ?? null,
    amazon_return_label_cost: order.amazonReturnLabelCost ?? null,
    amazon_return_label_status: order.amazonReturnLabelStatus ?? null,
    temu_fees_actual: order.temuFeesActual,
    temu_adjustment_actual: order.temuAdjustmentActual,
    temu_fees_synced_at: order.temuFeesSyncedAt,
    product_cost: order.productCost,
    product_cost_manual: order.productCostManual,
    shipping_service: order.shippingService,
    shipping_carrier: order.shippingCarrier,
    tracking_numbers: order.trackingNumbers ?? [],
    tracking_url: order.trackingUrl,
    shipment_status: order.shipmentStatus,
    delivered_at: order.deliveredAt,
    item_count: order.itemCount,
    cost: order.cost,
    profit: order.profit,
    synced_at: syncedAt,
  } as OrderRow;
}

function rowToOrder(
  row: Database["public"]["Tables"]["orders"]["Row"],
  lineItems: Database["public"]["Tables"]["order_line_items"]["Row"][],
): StoredOrder {
  return {
    shopifyId: row.shopify_id,
    orderNumber: row.order_number,
    createdAt: row.created_at,
    cancelledAt: row.cancelled_at ?? null,
    financialStatus: row.financial_status,
    fulfillmentStatus: row.fulfillment_status,
    tags: row.tags,
    buyerName: row.buyer_name,
    ebayUsername:
      row.ebay_username ??
      parseEbayUsernameForOrder({
        buyerName: row.buyer_name,
        tags: row.tags,
      }),
    ebayOrderId: row.ebay_order_id ?? null,
    amazonOrderId: row.amazon_order_id ?? null,
    temuOrderId: row.temu_order_id ?? null,
    amazonDeliverByAt: row.amazon_deliver_by_at ?? null,
    ebayDeliverByAt: row.ebay_deliver_by_at ?? null,
    shippingAddress: shippingAddressFromFields(row),
    latitude: row.latitude != null ? Number(row.latitude) : null,
    longitude: row.longitude != null ? Number(row.longitude) : null,
    geocodeRegion: row.geocode_region,
    geocodedAt: row.geocoded_at,
    currency: row.currency,
    revenue: Number(row.revenue),
    refundAmount: row.refund_amount != null ? Number(row.refund_amount) : 0,
    refundedAt: row.refunded_at ?? null,
    subtotal: Number(row.subtotal),
    tax: Number(row.tax),
    shippingCharged: Number(row.shipping_charged),
    shippingLabelCost:
      row.shipping_label_cost != null
        ? Number(row.shipping_label_cost)
        : null,
    shippingLabelGid: row.shipping_label_gid ?? null,
    ebayFeeRate: row.ebay_fee_rate != null ? Number(row.ebay_fee_rate) : null,
    ebayAdsFeeRate:
      row.ebay_ads_fee_rate != null ? Number(row.ebay_ads_fee_rate) : null,
    ebayFeesActual:
      row.ebay_fees_actual != null ? Number(row.ebay_fees_actual) : null,
    ebayAdsFeeActual:
      row.ebay_ads_fee_actual != null ? Number(row.ebay_ads_fee_actual) : null,
    ebayFeesSyncedAt: row.ebay_fees_synced_at ?? null,
    amazonFeesActual:
      row.amazon_fees_actual != null ? Number(row.amazon_fees_actual) : null,
    amazonAdsFeeActual:
      row.amazon_ads_fee_actual != null
        ? Number(row.amazon_ads_fee_actual)
        : null,
    amazonFeesSyncedAt: row.amazon_fees_synced_at ?? null,
    ...readAmazonFinancialFields(row),
    temuFeesActual:
      row.temu_fees_actual != null ? Number(row.temu_fees_actual) : null,
    temuAdjustmentActual:
      row.temu_adjustment_actual != null
        ? Number(row.temu_adjustment_actual)
        : null,
    temuFeesSyncedAt: row.temu_fees_synced_at ?? null,
    temuPayoutActual:
      row.temu_payout_actual != null ? Number(row.temu_payout_actual) : null,
    temuRefundActual:
      row.temu_refund_actual != null ? Number(row.temu_refund_actual) : null,
    temuSettledAt: row.temu_settled_at ?? null,
    productCost: row.product_cost != null ? Number(row.product_cost) : null,
    productCostManual: row.product_cost_manual ?? false,
    shippingService: row.shipping_service,
    shippingCarrier: row.shipping_carrier,
    trackingNumbers: row.tracking_numbers ?? [],
    trackingUrl: row.tracking_url,
    shipmentStatus: row.shipment_status ?? null,
    deliveredAt: row.delivered_at ?? null,
    itemCount: row.item_count,
    cost: row.cost != null ? Number(row.cost) : null,
    profit: row.profit != null ? Number(row.profit) : null,
    platformFee: null,
    lineItems: lineItems.map((item) => ({
      id: item.shopify_line_item_id,
      title: item.title,
      quantity: item.quantity,
      sku: resolveLineItemSkuForDisplay(item.sku, item.title, item.temu_sku),
      temuSku: item.temu_sku,
      price: Number(item.price),
      productId: null,
      variantId: null,
      imageUrl: item.image_url,
      unitCost: null,
    })),
  };
}

/** Orders with line items — used to copy eBay fees/postage to new orders by SKU. */
export async function loadOrdersForSkuDefaults(): Promise<SkuDefaultSourceOrder[]> {
  const supabase = createSupabaseAdmin();

  const { data: orders, error: ordersError } = await supabase
    .from("orders")
    .select(
      "shopify_id, created_at, tags, shipping_label_cost, ebay_fee_rate, ebay_ads_fee_rate",
    )
    .order("created_at", { ascending: true });

  if (ordersError) {
    throw new Error(ordersError.message);
  }

  const allLineItems = await fetchAllLineItemsFromSupabase();
  const itemsByOrder = new Map<
    number,
    Pick<SkuDefaultSourceOrder["lineItems"][number], "sku" | "title">[]
  >();
  for (const item of allLineItems) {
    const list = itemsByOrder.get(item.shopify_order_id) ?? [];
    list.push({ sku: item.sku, title: item.title });
    itemsByOrder.set(item.shopify_order_id, list);
  }

  return (orders ?? []).map((row) => ({
    createdAt: row.created_at,
    tags: row.tags,
    ebayFeeRate:
      row.ebay_fee_rate != null ? Number(row.ebay_fee_rate) : null,
    ebayAdsFeeRate:
      row.ebay_ads_fee_rate != null ? Number(row.ebay_ads_fee_rate) : null,
    shippingLabelCost:
      row.shipping_label_cost != null
        ? Number(row.shipping_label_cost)
        : null,
    lineItems: itemsByOrder.get(row.shopify_id) ?? [],
  }));
}

export async function getOrdersFromSupabase(): Promise<OrdersDatabase> {
  const supabase = createSupabaseAdmin();
  const orders: Database["public"]["Tables"]["orders"]["Row"][] = [];
  const pageSize = 1000;

  for (let from = 0; from < 50000; from += pageSize) {
    const { data, error: ordersError } = await supabase
      .from("orders")
      .select("*")
      .order("created_at", { ascending: false })
      .range(from, from + pageSize - 1);

    if (ordersError) {
      throw new Error(ordersError.message);
    }

    const page = data ?? [];
    orders.push(...page);
    if (page.length < pageSize) break;
  }

  if (!orders?.length) {
    const { data: lastSync } = await supabase
      .from("sync_runs")
      .select("completed_at")
      .eq("status", "completed")
      .order("completed_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    return { syncedAt: lastSync?.completed_at ?? null, orders: [] };
  }

  const shopifyIds = orders.map((o) => o.shopify_id);
  const shopifyIdSet = new Set(shopifyIds);
  const allLineItems = await fetchAllLineItemsFromSupabase();

  const itemsByOrder = new Map<number, LineItemRow[]>();
  for (const item of allLineItems) {
    if (!shopifyIdSet.has(item.shopify_order_id)) {
      continue;
    }
    const list = itemsByOrder.get(item.shopify_order_id) ?? [];
    list.push(item);
    itemsByOrder.set(item.shopify_order_id, list);
  }

  const syncedAt =
    orders.reduce<string | null>((latest, row) => {
      if (!latest || row.synced_at > latest) {
        return row.synced_at;
      }
      return latest;
    }, null) ?? null;

  return {
    syncedAt,
    orders: await applyProductCostsToOrders(
      orders.map((row) =>
        rowToOrder(row, itemsByOrder.get(row.shopify_id) ?? []),
      ),
    ),
  };
}

export async function deleteOrderFromSupabase(
  shopifyId: number,
): Promise<boolean> {
  const existing = await getOrderFromSupabase(shopifyId);
  if (!existing) {
    return false;
  }

  const supabase = createSupabaseAdmin();

  const { error: itemsError } = await supabase
    .from("order_line_items")
    .delete()
    .eq("shopify_order_id", shopifyId);

  if (itemsError) {
    throw new Error(itemsError.message);
  }

  const { error: orderError } = await supabase
    .from("orders")
    .delete()
    .eq("shopify_id", shopifyId);

  if (orderError) {
    throw new Error(orderError.message);
  }

  await markOrderDeleted(shopifyId);
  return true;
}

export async function saveOrdersToSupabase(
  orders: StoredOrder[],
  syncedAt: string,
  stats?: {
    postageLabelsFound: number;
    trackingFound: number;
  },
): Promise<OrdersDatabase> {
  const supabase = createSupabaseAdmin();
  const deletedIds = await getDeletedOrderIds();
  const importableOrders = orders.filter(
    (order) => !deletedIds.has(order.shopifyId),
  );


  const existingRows = await fetchExistingOrderRows(supabase);

  const existingById = new Map(
    existingRows.map((r) => [r.shopify_id, r]),
  );
  const existingAmazonIds = new Set(
    existingRows
      .map((row) => row.amazon_order_id?.trim())
      .filter((id): id is string => Boolean(id)),
  );
  const seenIncomingAmazonIds = new Set<string>();
  const dedupedImportableOrders = importableOrders.filter((order) => {
    const amazonOrderId = order.amazonOrderId?.trim();
    if (!amazonOrderId) return true;
    const alreadyStored = existingById.has(order.shopifyId);
    if (!alreadyStored && seenIncomingAmazonIds.has(amazonOrderId)) return false;
    if (!alreadyStored && existingAmazonIds.has(amazonOrderId)) return false;
    seenIncomingAmazonIds.add(amazonOrderId);
    return true;
  });

  // Keep Temu Estimated-revenue amounts when Shopify still has base-only / £0 totals.
  const temuMoneyPreserveIds = new Set(
    dedupedImportableOrders
      .filter((order) => {
        if (getSalesChannel(order.tags) !== "Temu") return false;
        const previous = existingById.get(order.shopifyId);
        if (!previous || previous.revenue == null) return false;
        return Number(previous.revenue) > order.revenue + 0.009;
      })
      .map((order) => order.shopifyId),
  );

  const previousLinePriceById = new Map<number, number>();
  if (temuMoneyPreserveIds.size > 0) {
    const { data: previousLines } = await supabase
      .from("order_line_items")
      .select("shopify_line_item_id, shopify_order_id, price")
      .in("shopify_order_id", [...temuMoneyPreserveIds]);
    for (const line of previousLines ?? []) {
      if (Number(line.price) > 0) {
        previousLinePriceById.set(
          line.shopify_line_item_id,
          Number(line.price),
        );
      }
    }
  }

  const defaultSource = await loadOrdersForSkuDefaults();
  const skuDefaults = buildSkuCostDefaultsFromOrders([
    ...defaultSource,
    ...dedupedImportableOrders,
  ]);

  const merged = await applyProductCostsToOrders(
    applySkuCostDefaultsToOrders(
      dedupedImportableOrders.map((order) => {
      const previous = existingById.get(order.shopifyId);
      const previousAddress = previous
        ? shippingAddressFromFields(previous)
        : null;

      const identity = mergeBuyerIdentityOnSync(previous, {
        buyerName: order.buyerName,
        ebayUsername: order.ebayUsername,
        tags: order.tags,
        parseEbayUsername: parseEbayUsernameForOrder,
      });

      const shippingAddress = mergeShippingAddressOnSync(
        previousAddress,
        order.shippingAddress,
      );

      const addressChanged =
        shippingAddressFingerprint(shippingAddress) !==
        shippingAddressFingerprint(previousAddress);

      const keepTemuMoney = temuMoneyPreserveIds.has(order.shopifyId);
      const keepTemuTax =
        getSalesChannel(order.tags) === "Temu" &&
        Number(previous?.tax ?? 0) > 0 &&
        Number(order.tax ?? 0) === 0;
      const previousRefundAmount =
        previous?.refund_amount != null ? Number(previous.refund_amount) : 0;
      const incomingRefundAmount = order.refundAmount ?? 0;
      const keepMarketplaceRefund =
        previousRefundAmount > incomingRefundAmount + 0.009;
      const refundAmount = keepMarketplaceRefund
        ? previousRefundAmount
        : incomingRefundAmount;
      const refundedAt = keepMarketplaceRefund
        ? previous?.refunded_at ?? order.refundedAt ?? null
        : order.refundedAt ?? previous?.refunded_at ?? null;
      const previousStatus = previous?.financial_status?.trim().toLowerCase() ?? "";
      const incomingStatus = order.financialStatus.trim().toLowerCase();
      const keepRefundStatus =
        (previousStatus === "refunded" ||
          previousStatus === "partially_refunded") &&
        incomingStatus !== "refunded" &&
        incomingStatus !== "partially_refunded";
      const previousTracking = previous?.tracking_numbers ?? [];
      const keepTemuTracking =
        getSalesChannel(order.tags) === "Temu" &&
        previousTracking.length > 0 &&
        !(order.trackingNumbers?.length);

      return {
        ...order,
        ...(keepTemuMoney && previous
          ? {
              revenue: Number(previous.revenue),
              subtotal: Number(previous.subtotal),
              tax: Number(previous.tax ?? 0),
              shippingCharged: Number(previous.shipping_charged ?? 0),
              lineItems: order.lineItems.map((item) => ({
                ...item,
                price:
                  previousLinePriceById.get(item.id) ?? item.price,
              })),
            }
          : {}),
        ...(keepTemuTax && previous
          ? { tax: Number(previous.tax ?? 0) }
          : {}),
        ...(keepTemuTracking
          ? {
              trackingNumbers: previousTracking,
              shippingCarrier:
                order.shippingCarrier || previous?.shipping_carrier || null,
            }
          : {}),
        refundAmount,
        refundedAt,
        financialStatus: keepRefundStatus
          ? previous!.financial_status
          : order.financialStatus,
        buyerName: identity.buyerName,
        ebayUsername: identity.ebayUsername,
        ebayOrderId: order.ebayOrderId ?? previous?.ebay_order_id ?? null,
        amazonOrderId:
          order.amazonOrderId ?? previous?.amazon_order_id ?? null,
        temuOrderId: order.temuOrderId ?? previous?.temu_order_id ?? null,
        amazonDeliverByAt:
          order.amazonDeliverByAt ?? previous?.amazon_deliver_by_at ?? null,
        ebayDeliverByAt:
          order.ebayDeliverByAt ?? previous?.ebay_deliver_by_at ?? null,
        ebayFeesActual:
          order.ebayFeesActual ?? previous?.ebay_fees_actual ?? null,
        ebayAdsFeeActual:
          order.ebayAdsFeeActual ?? previous?.ebay_ads_fee_actual ?? null,
        ebayFeesSyncedAt:
          order.ebayFeesSyncedAt ?? previous?.ebay_fees_synced_at ?? null,
        amazonFeesActual:
          order.amazonFeesActual ??
          (previous?.amazon_fees_actual != null
            ? Number(previous.amazon_fees_actual)
            : null),
        amazonAdsFeeActual:
          order.amazonAdsFeeActual ??
          (previous?.amazon_ads_fee_actual != null
            ? Number(previous.amazon_ads_fee_actual)
            : null),
        amazonFeesSyncedAt:
          order.amazonFeesSyncedAt ?? previous?.amazon_fees_synced_at ?? null,
        ...readAmazonFinancialFields({
          amazon_fees_deferred:
            order.amazonFeesDeferred ??
            (previous as { amazon_fees_deferred?: number | null } | undefined)
              ?.amazon_fees_deferred ??
            null,
          amazon_ads_fee_deferred:
            order.amazonAdsFeeDeferred ??
            (previous as { amazon_ads_fee_deferred?: number | null } | undefined)
              ?.amazon_ads_fee_deferred ??
            null,
          amazon_fee_status:
            order.amazonFeeStatus ??
            (previous as { amazon_fee_status?: string | null } | undefined)
              ?.amazon_fee_status ??
            null,
          amazon_fees_deferred_synced_at:
            order.amazonFeesDeferredSyncedAt ??
            (
              previous as
                | { amazon_fees_deferred_synced_at?: string | null }
                | undefined
            )?.amazon_fees_deferred_synced_at ??
            null,
          amazon_label_cost:
            order.amazonLabelCost ??
            (previous as { amazon_label_cost?: number | null } | undefined)
              ?.amazon_label_cost ??
            null,
          amazon_label_status:
            order.amazonLabelStatus ??
            (previous as { amazon_label_status?: string | null } | undefined)
              ?.amazon_label_status ??
            null,
          amazon_label_synced_at:
            order.amazonLabelSyncedAt ??
            (previous as { amazon_label_synced_at?: string | null } | undefined)
              ?.amazon_label_synced_at ??
            null,
          amazon_postage_source:
            order.amazonPostageSource ??
            (previous as { amazon_postage_source?: string | null } | undefined)
              ?.amazon_postage_source ??
            null,
          amazon_fba:
            order.amazonFba ??
            (previous as { amazon_fba?: boolean | null } | undefined)
              ?.amazon_fba ??
            null,
          amazon_return_label_cost:
            order.amazonReturnLabelCost ??
            (
              previous as
                | { amazon_return_label_cost?: number | null }
                | undefined
            )?.amazon_return_label_cost ??
            null,
          amazon_return_label_status:
            order.amazonReturnLabelStatus ??
            (
              previous as
                | { amazon_return_label_status?: string | null }
                | undefined
            )?.amazon_return_label_status ??
            null,
        }),
        temuFeesActual:
          order.temuFeesActual ??
          (previous?.temu_fees_actual != null
            ? Number(previous.temu_fees_actual)
            : null),
        temuAdjustmentActual:
          order.temuAdjustmentActual ??
          (previous?.temu_adjustment_actual != null
            ? Number(previous.temu_adjustment_actual)
            : null),
        temuFeesSyncedAt:
          order.temuFeesSyncedAt ?? previous?.temu_fees_synced_at ?? null,
        shippingAddress,
        shippingLabelCost:
          order.shippingLabelCost ??
          (previous?.shipping_label_cost != null
            ? Number(previous.shipping_label_cost)
            : null),
        shippingLabelGid:
          order.shippingLabelGid ?? previous?.shipping_label_gid ?? null,
        ebayFeeRate:
          order.ebayFeeRate ??
          (previous?.ebay_fee_rate != null
            ? Number(previous.ebay_fee_rate)
            : null),
        ebayAdsFeeRate:
          order.ebayAdsFeeRate ??
          (previous?.ebay_ads_fee_rate != null
            ? Number(previous.ebay_ads_fee_rate)
            : null),
        productCostManual:
          order.productCostManual || (previous?.product_cost_manual ?? false),
        productCost:
          order.productCostManual && order.productCost != null
            ? order.productCost
            : previous?.product_cost_manual && previous?.product_cost != null
              ? Number(previous.product_cost)
              : order.productCost,
        latitude: addressChanged
          ? null
          : previous?.latitude != null
            ? Number(previous.latitude)
            : order.latitude,
        longitude: addressChanged
          ? null
          : previous?.longitude != null
            ? Number(previous.longitude)
            : order.longitude,
        geocodeRegion: addressChanged
          ? null
          : previous?.geocode_region ?? order.geocodeRegion,
        geocodedAt: addressChanged
          ? null
          : previous?.geocoded_at ?? order.geocodedAt,
      };
      }),
      skuDefaults,
    ),
  );

  for (let i = 0; i < merged.length; i += BATCH_SIZE) {
    const batch = merged.slice(i, i + BATCH_SIZE);
    const rows = batch.map((o) => orderToRow(o, syncedAt));

    const { error: upsertError } = await supabase
      .from("orders")
      .upsert(rows, { onConflict: "shopify_id" });

    if (upsertError) {
      throw new Error(upsertError.message);
    }

    const orderIds = batch.map((o) => o.shopifyId);

    const { error: deleteItemsError } = await supabase
      .from("order_line_items")
      .delete()
      .in("shopify_order_id", orderIds);

    if (deleteItemsError) {
      throw new Error(deleteItemsError.message);
    }

    const lineRows: LineItemInsert[] = batch.flatMap((order) =>
      order.lineItems.map((item) => ({
        shopify_line_item_id: item.id,
        shopify_order_id: order.shopifyId,
        title: item.title,
        quantity: item.quantity,
        sku: item.sku,
        temu_sku: item.temuSku,
        price: item.price,
        image_url: item.imageUrl,
      })),
    );

    if (lineRows.length) {
      const { error: insertItemsError } = await supabase
        .from("order_line_items")
        .insert(lineRows);

      if (insertItemsError) {
        throw new Error(insertItemsError.message);
      }
    }
  }

  await supabase.from("sync_runs").insert({
    completed_at: syncedAt,
    orders_imported: merged.length,
    postage_labels_found: stats?.postageLabelsFound ?? 0,
    tracking_found: stats?.trackingFound ?? 0,
    status: "completed",
  });

  if (isSupabaseConfigured()) {
    const { reconcileInventoryConsumption } = await import(
      "@/lib/inventory/master-child"
    );
    await reconcileInventoryConsumption(merged);
  }

  return getOrdersFromSupabase();
}

export async function getOrderFromSupabase(
  shopifyId: number,
): Promise<StoredOrder | null> {
  const supabase = createSupabaseAdmin();

  const { data: row, error: orderError } = await supabase
    .from("orders")
    .select("*")
    .eq("shopify_id", shopifyId)
    .maybeSingle();

  if (orderError) {
    throw new Error(orderError.message);
  }

  if (!row) {
    return null;
  }

  const { data: lineItems, error: itemsError } = await supabase
    .from("order_line_items")
    .select("*")
    .eq("shopify_order_id", shopifyId);

  if (itemsError) {
    throw new Error(itemsError.message);
  }

  return applyProductCostsToOrder(rowToOrder(row, lineItems ?? []));
}

export async function updateOrderCostsInSupabase(
  shopifyId: number,
  updates: {
    ebayFeeRate?: number | null;
    ebayAdsFeeRate?: number | null;
    shippingLabelCost?: number | null;
    shippingLabelGid?: string | null;
    productCost?: number | null;
    productCostManual?: boolean;
  },
): Promise<StoredOrder> {
  const supabase = createSupabaseAdmin();
  const existing = await getOrderFromSupabase(shopifyId);

  if (!existing) {
    throw new Error("Order not found");
  }

  const updated = await applyProductCostsToOrder({
    ...existing,
    ebayFeeRate:
      updates.ebayFeeRate !== undefined
        ? updates.ebayFeeRate
        : existing.ebayFeeRate,
    ebayAdsFeeRate:
      updates.ebayAdsFeeRate !== undefined
        ? updates.ebayAdsFeeRate
        : existing.ebayAdsFeeRate,
    shippingLabelCost:
      updates.shippingLabelCost !== undefined
        ? updates.shippingLabelCost
        : existing.shippingLabelCost,
    amazonPostageSource:
      updates.shippingLabelCost !== undefined &&
      isAmazonFeesPostageInScope(existing.createdAt)
        ? "manual"
        : existing.amazonPostageSource,
    shippingLabelGid:
      updates.shippingLabelGid !== undefined
        ? updates.shippingLabelGid
        : existing.shippingLabelGid,
    productCost:
      updates.productCost !== undefined
        ? updates.productCost
        : existing.productCost,
    productCostManual:
      updates.productCostManual !== undefined
        ? updates.productCostManual
        : existing.productCostManual,
  });

  const { error } = await supabase
    .from("orders")
    .update({
      ebay_fee_rate: updated.ebayFeeRate,
      ebay_ads_fee_rate: updated.ebayAdsFeeRate,
      shipping_label_cost: updated.shippingLabelCost,
      shipping_label_gid: updated.shippingLabelGid,
      product_cost: updated.productCost,
      product_cost_manual: updated.productCostManual,
      amazon_postage_source: updated.amazonPostageSource ?? null,
      cost: updated.cost,
      profit: updated.profit,
    } as never)
    .eq("shopify_id", shopifyId);

  if (error) {
    throw new Error(error.message);
  }

  return updated;
}

export async function getOrderCountFromSupabase(): Promise<number> {
  const supabase = createSupabaseAdmin();
  const { count, error } = await supabase
    .from("orders")
    .select("*", { count: "exact", head: true });

  if (error) {
    throw new Error(error.message);
  }

  return count ?? 0;
}
