import { readAmazonFinancialFields } from "@/lib/orders/amazon-profit";
import { withComputedFinancials } from "@/lib/orders/financials";
import { parseEbayUsernameForOrder } from "@/lib/orders/ebay-buyer";
import { shippingAddressFromFields } from "@/lib/orders/shipping-address";
import type { StoredOrder } from "@/lib/orders/types";
import { createSupabaseAdmin } from "@/lib/supabase/client";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import { attachTemuProfitInputs } from "@/lib/temu/attach-profit-inputs";
import { TEMU_PROFIT_CUTOFF_ISO } from "@/lib/temu/profit-postage";
import type { Database } from "@/lib/supabase/database.types";

const BATCH_SIZE = 100;

type OrderRow = Database["public"]["Tables"]["orders"]["Row"];

function rowToRefreshOrder(row: OrderRow): StoredOrder {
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
      row.shipping_label_cost != null ? Number(row.shipping_label_cost) : null,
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
    lineItems: [],
  };
}

async function loadTemuOrdersForRefresh(options: {
  shopifyIds?: number[];
  temuOrderIds?: string[];
}): Promise<StoredOrder[]> {
  const supabase = createSupabaseAdmin();
  const orders: StoredOrder[] = [];

  if (options.shopifyIds?.length) {
    for (let i = 0; i < options.shopifyIds.length; i += BATCH_SIZE) {
      const chunk = options.shopifyIds.slice(i, i + BATCH_SIZE);
      const { data, error } = await supabase
        .from("orders")
        .select("*")
        .in("shopify_id", chunk)
        .gte("created_at", TEMU_PROFIT_CUTOFF_ISO);
      if (error) throw new Error(error.message);
      for (const row of (data ?? []) as OrderRow[]) {
        orders.push(rowToRefreshOrder(row));
      }
    }
    return orders;
  }

  if (options.temuOrderIds?.length) {
    for (let i = 0; i < options.temuOrderIds.length; i += BATCH_SIZE) {
      const chunk = options.temuOrderIds.slice(i, i + BATCH_SIZE);
      const { data, error } = await supabase
        .from("orders")
        .select("*")
        .in("temu_order_id", chunk)
        .gte("created_at", TEMU_PROFIT_CUTOFF_ISO);
      if (error) throw new Error(error.message);
      for (const row of (data ?? []) as OrderRow[]) {
        orders.push(rowToRefreshOrder(row));
      }
    }
    return orders;
  }

  for (let from = 0; from < 20000; from += 1000) {
    const { data, error } = await supabase
      .from("orders")
      .select("*")
      .not("temu_order_id", "is", null)
      .gte("created_at", TEMU_PROFIT_CUTOFF_ISO)
      .order("shopify_id", { ascending: true })
      .range(from, from + 999);
    if (error) throw new Error(error.message);
    const page = (data ?? []) as OrderRow[];
    for (const row of page) {
      orders.push(rowToRefreshOrder(row));
    }
    if (page.length < 1000) break;
  }
  return orders;
}

/**
 * Recalculate cost and profit for touched Temu orders only.
 * Does not change product_cost, shipping_label_cost, or refund records.
 */
export async function refreshTemuOrderFinancials(options?: {
  shopifyIds?: number[];
  temuOrderIds?: string[];
}): Promise<number> {
  if (!isSupabaseConfigured()) {
    return 0;
  }

  const loaded = await loadTemuOrdersForRefresh({
    shopifyIds: options?.shopifyIds,
    temuOrderIds: options?.temuOrderIds,
  });
  const temuOrders = loaded.filter((order) =>
    Boolean(order.temuOrderId?.trim() || order.tags?.toLowerCase().includes("temu")),
  );
  if (!temuOrders.length) {
    return 0;
  }

  const attached = await attachTemuProfitInputs(temuOrders);
  const supabase = createSupabaseAdmin();
  let updated = 0;

  for (let i = 0; i < attached.length; i += BATCH_SIZE) {
    const batch = attached.slice(i, i + BATCH_SIZE);
    for (const order of batch) {
      const computed = withComputedFinancials(order);
      const { error } = await supabase
        .from("orders")
        .update({
          cost: computed.cost,
          profit: computed.profit,
        })
        .eq("shopify_id", order.shopifyId);
      if (error) throw new Error(error.message);
      updated += 1;
    }
  }

  return updated;
}

export async function refreshTouchedTemuOrdersByShopifyId(
  shopifyIds: Array<number | null | undefined>,
): Promise<number> {
  const ids = [
    ...new Set(
      shopifyIds.filter((id): id is number => typeof id === "number" && id > 0),
    ),
  ];
  if (!ids.length) return 0;
  return refreshTemuOrderFinancials({ shopifyIds: ids });
}
