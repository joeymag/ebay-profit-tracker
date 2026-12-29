import { fetchEbayTransactionsInRange } from "@/lib/ebay/client";
import {
  ebayFulfillmentFetch,
  getEbayFulfillmentOrder,
} from "@/lib/ebay/fulfillment-client";
import { normalizeEbayOrderIdKey } from "@/lib/ebay/order-id";
import { withComputedFinancials } from "@/lib/orders/financials";
import { refundStatusForAmount } from "@/lib/orders/refunds";
import type { StoredOrder } from "@/lib/orders/types";
import { createSupabaseAdmin } from "@/lib/supabase/client";

export type SyncEbayRefundsResult = {
  ok: true;
  days: number;
  refundTransactions: number;
  refundedOrders: number;
  updated: number;
  unmatchedOrderIds: string[];
  syncedAt: string;
};

type EbayRefundOrderRow = {
  shopify_id: number;
  ebay_order_id: string;
  created_at: string;
  cancelled_at: string | null;
  financial_status: string;
  fulfillment_status: string | null;
  tags: string | null;
  currency: string;
  revenue: number;
  subtotal: number;
  tax: number;
  shipping_charged: number;
  shipping_label_cost: number | null;
  product_cost: number | null;
  ebay_fee_rate: number | null;
  ebay_ads_fee_rate: number | null;
  ebay_fees_actual: number | null;
  ebay_ads_fee_actual: number | null;
  refund_amount: number;
  refunded_at: string | null;
};

type RefundHit = {
  amount: number;
  refundedAt: string | null;
  fullyRefunded: boolean;
};

function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

function parseAmount(value: string | undefined): number {
  const amount = Number.parseFloat(value ?? "");
  return Number.isFinite(amount) ? Math.abs(amount) : 0;
}

function registerRefund(
  refunds: Map<string, RefundHit>,
  orderId: string,
  hit: RefundHit,
  mode: "add" | "replace" = "add",
) {
  const key = normalizeEbayOrderIdKey(orderId);
  const existing = refunds.get(key);
  if (!existing) {
    refunds.set(key, hit);
    return;
  }
  refunds.set(key, {
    amount:
      mode === "add"
        ? roundMoney(existing.amount + hit.amount)
        : roundMoney(Math.max(existing.amount, hit.amount)),
    refundedAt: existing.refundedAt ?? hit.refundedAt,
    fullyRefunded: existing.fullyRefunded || hit.fullyRefunded,
  });
}

function lookupRefund(
  refunds: Map<string, RefundHit>,
  ebayOrderId: string,
): RefundHit | undefined {
  return refunds.get(normalizeEbayOrderIdKey(ebayOrderId));
}

function buildStoredOrderFromRow(
  row: EbayRefundOrderRow,
  refundAmount: number,
  refundedAt: string | null,
  financialStatus: string,
): StoredOrder {
  return {
    shopifyId: row.shopify_id,
    orderNumber: "",
    createdAt: row.created_at,
    cancelledAt: row.cancelled_at,
    financialStatus,
    fulfillmentStatus: row.fulfillment_status,
    tags: row.tags,
    buyerName: null,
    ebayUsername: null,
    ebayOrderId: row.ebay_order_id,
    amazonOrderId: null,
    temuOrderId: null,
    amazonDeliverByAt: null,
    ebayDeliverByAt: null,
    shippingAddress: null,
    latitude: null,
    longitude: null,
    geocodeRegion: null,
    geocodedAt: null,
    currency: row.currency,
    revenue: Number(row.revenue),
    refundAmount,
    refundedAt,
    subtotal: Number(row.subtotal),
    tax: Number(row.tax),
    shippingCharged: Number(row.shipping_charged),
    shippingLabelCost:
      row.shipping_label_cost != null ? Number(row.shipping_label_cost) : null,
    shippingLabelGid: null,
    ebayFeeRate: row.ebay_fee_rate != null ? Number(row.ebay_fee_rate) : null,
    ebayAdsFeeRate:
      row.ebay_ads_fee_rate != null ? Number(row.ebay_ads_fee_rate) : null,
    ebayFeesActual:
      row.ebay_fees_actual != null ? Number(row.ebay_fees_actual) : null,
    ebayAdsFeeActual:
      row.ebay_ads_fee_actual != null ? Number(row.ebay_ads_fee_actual) : null,
    ebayFeesSyncedAt: null,
    amazonFeesActual: null,
    amazonAdsFeeActual: null,
    amazonFeesSyncedAt: null,
    temuFeesActual: null,
    temuAdjustmentActual: null,
    temuFeesSyncedAt: null,
    productCost: row.product_cost != null ? Number(row.product_cost) : null,
    productCostManual: false,
    shippingService: null,
    shippingCarrier: null,
    trackingNumbers: [],
    trackingUrl: null,
    shipmentStatus: null,
    deliveredAt: null,
    itemCount: 0,
    platformFee: null,
    cost: null,
    profit: null,
    lineItems: [],
  };
}

async function loadRefundedFulfillmentOrders(
  start: Date,
  end: Date,
): Promise<Array<{ orderId: string; paymentStatus: string }>> {
  const found: Array<{ orderId: string; paymentStatus: string }> = [];
  const filter = `lastmodifieddate:[${start.toISOString()}..${end.toISOString()}]`;
  let offset = 0;

  for (let page = 0; page < 10; page += 1) {
    const { data } = await ebayFulfillmentFetch<{
      orders?: Array<{
        orderId?: string;
        orderPaymentStatus?: string;
      }>;
    }>(`/order?filter=${encodeURIComponent(filter)}&limit=50&offset=${offset}`);
    const batch = data.orders ?? [];
    for (const order of batch) {
      const orderId = order.orderId?.trim();
      const paymentStatus = order.orderPaymentStatus?.trim() ?? "";
      if (
        orderId &&
        (paymentStatus === "FULLY_REFUNDED" ||
          paymentStatus === "PARTIALLY_REFUNDED")
      ) {
        found.push({ orderId, paymentStatus });
      }
    }
    if (batch.length < 50) break;
    offset += 50;
  }

  return found;
}

export async function syncEbayRefundsFromApis(options?: {
  days?: number;
}): Promise<SyncEbayRefundsResult> {
  const days = Math.min(Math.max(options?.days ?? 120, 1), 365);
  const end = new Date(Date.now() - 2 * 60 * 1000);
  const start = new Date(end.getTime() - days * 24 * 60 * 60 * 1000);
  const refunds = new Map<string, RefundHit>();

  const transactions = await fetchEbayTransactionsInRange(start, end, {
    transactionType: "REFUND",
  });
  for (const transaction of transactions) {
    const orderId = transaction.orderId?.trim();
    if (!orderId) continue;
    const amount = parseAmount(transaction.amount?.value);
    if (amount <= 0) continue;
    registerRefund(refunds, orderId, {
      amount: roundMoney(amount),
      refundedAt: transaction.transactionDate?.trim() || null,
      fullyRefunded: false,
    });
  }

  const fulfillmentRefunds = await loadRefundedFulfillmentOrders(start, end);
  for (const order of fulfillmentRefunds) {
    const existing = lookupRefund(refunds, order.orderId);
    if (existing && existing.amount > 0) {
      registerRefund(
        refunds,
        order.orderId,
        {
          ...existing,
          amount: 0,
          fullyRefunded:
            existing.fullyRefunded || order.paymentStatus === "FULLY_REFUNDED",
        },
        "replace",
      );
      continue;
    }

    const detail = await getEbayFulfillmentOrder(order.orderId);
    const refundLines = detail?.paymentSummary?.refunds ?? [];
    const amount = roundMoney(
      refundLines.reduce(
        (sum, refund) => sum + parseAmount(refund.amount?.value),
        0,
      ),
    );
    const refundedAt =
      refundLines.find((refund) => refund.refundDate)?.refundDate ?? null;
    registerRefund(refunds, order.orderId, {
      amount,
      refundedAt,
      fullyRefunded:
        order.paymentStatus === "FULLY_REFUNDED" ||
        detail?.orderPaymentStatus === "FULLY_REFUNDED",
    });
  }

  const supabase = createSupabaseAdmin();
  const { data: rows, error } = await supabase
    .from("orders")
    .select(
      "shopify_id, ebay_order_id, created_at, cancelled_at, financial_status, fulfillment_status, tags, currency, revenue, subtotal, tax, shipping_charged, shipping_label_cost, product_cost, ebay_fee_rate, ebay_ads_fee_rate, ebay_fees_actual, ebay_ads_fee_actual, refund_amount, refunded_at",
    )
    .not("ebay_order_id", "is", null);

  if (error) {
    throw new Error(error.message);
  }

  const ebayOrders = (rows ?? []).filter(
    (row): row is EbayRefundOrderRow => Boolean(row.ebay_order_id?.trim()),
  );

  const unmatched = new Set<string>();
  for (const [orderId] of refunds) {
    const matched = ebayOrders.some(
      (row) =>
        normalizeEbayOrderIdKey(row.ebay_order_id) ===
        normalizeEbayOrderIdKey(orderId),
    );
    if (!matched) unmatched.add(orderId);
  }

  let updated = 0;
  let refundedOrders = 0;
  const syncedAt = new Date().toISOString();

  for (const row of ebayOrders) {
    const hit = lookupRefund(refunds, row.ebay_order_id);
    if (!hit) continue;

    const revenue = Number(row.revenue);
    const refundAmount = roundMoney(
      hit.amount > 0 ? hit.amount : hit.fullyRefunded ? revenue : 0,
    );
    if (refundAmount <= 0) continue;

    refundedOrders += 1;
    const financialStatus = refundStatusForAmount(
      revenue,
      refundAmount,
      row.financial_status,
    );
    const refundedAt = hit.refundedAt ?? row.refunded_at ?? syncedAt;
    const previousAmount = Number(row.refund_amount ?? 0);
    if (
      Math.abs(previousAmount - refundAmount) < 0.009 &&
      row.financial_status === financialStatus
    ) {
      continue;
    }

    const computed = withComputedFinancials(
      buildStoredOrderFromRow(row, refundAmount, refundedAt, financialStatus),
    );
    const { error: updateError } = await supabase
      .from("orders")
      .update({
        refund_amount: refundAmount,
        refunded_at: refundedAt,
        financial_status: financialStatus,
        cost: computed.cost,
        profit: computed.profit,
      })
      .eq("shopify_id", row.shopify_id);

    if (updateError) {
      throw new Error(updateError.message);
    }
    updated += 1;
  }

  return {
    ok: true,
    days,
    refundTransactions: transactions.length,
    refundedOrders,
    updated,
    unmatchedOrderIds: [...unmatched].slice(0, 8),
    syncedAt,
  };
}
