import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { computeOrderFinancials } from "../src/lib/orders/financials";
import { effectiveProductCost } from "../src/lib/orders/product-cost-vat";
import { computePlatformFee } from "../src/lib/orders/platform-fees";
import { createSupabaseAdmin } from "../src/lib/supabase/client";
import {
  applyTemuProfitInputs,
  loadTemuSettlementProfitIndex,
} from "../src/lib/temu/attach-profit-inputs";
import { TEMU_PROFIT_CUTOFF_ISO } from "../src/lib/temu/profit-postage";
import type { StoredOrder } from "../src/lib/orders/types";

type OrderRow = {
  shopify_id: number;
  order_number: string;
  created_at: string;
  cancelled_at: string | null;
  financial_status: string;
  tags: string | null;
  temu_order_id: string | null;
  revenue: number | string;
  refund_amount: number | string | null;
  product_cost: number | string | null;
  shipping_label_cost: number | string | null;
  temu_fees_actual: number | string | null;
  temu_adjustment_actual: number | string | null;
  temu_payout_actual: number | string | null;
  temu_refund_actual: number | string | null;
  temu_settled_at: string | null;
  cost: number | string | null;
  profit: number | string | null;
};

function num(value: number | string | null | undefined): number | null {
  if (value == null || value === "") return null;
  const amount = Number(value);
  return Number.isFinite(amount) ? amount : null;
}

function stubOrder(row: OrderRow): StoredOrder {
  return {
    shopifyId: row.shopify_id,
    orderNumber: row.order_number,
    createdAt: row.created_at,
    cancelledAt: row.cancelled_at,
    financialStatus: row.financial_status,
    fulfillmentStatus: null,
    tags: row.tags,
    buyerName: null,
    ebayUsername: null,
    ebayOrderId: null,
    amazonOrderId: null,
    temuOrderId: row.temu_order_id,
    amazonDeliverByAt: null,
    ebayDeliverByAt: null,
    shippingAddress: null,
    latitude: null,
    longitude: null,
    geocodeRegion: null,
    geocodedAt: null,
    currency: "GBP",
    revenue: num(row.revenue) ?? 0,
    refundAmount: num(row.refund_amount) ?? 0,
    refundedAt: null,
    subtotal: num(row.revenue) ?? 0,
    tax: 0,
    shippingCharged: 0,
    shippingLabelCost: num(row.shipping_label_cost),
    shippingLabelGid: null,
    ebayFeeRate: null,
    ebayAdsFeeRate: null,
    ebayFeesActual: null,
    ebayAdsFeeActual: null,
    ebayFeesSyncedAt: null,
    amazonFeesActual: null,
    amazonAdsFeeActual: null,
    amazonFeesSyncedAt: null,
    temuFeesActual: num(row.temu_fees_actual),
    temuAdjustmentActual: num(row.temu_adjustment_actual),
    temuFeesSyncedAt: null,
    temuPayoutActual: num(row.temu_payout_actual),
    temuRefundActual: num(row.temu_refund_actual),
    temuSettledAt: row.temu_settled_at,
    productCost: num(row.product_cost),
    productCostManual: false,
    shippingService: null,
    shippingCarrier: null,
    trackingNumbers: [],
    trackingUrl: null,
    shipmentStatus: null,
    deliveredAt: null,
    itemCount: 0,
    platformFee: null,
    cost: num(row.cost),
    profit: num(row.profit),
    lineItems: [],
  };
}

function legacyFinancials(order: StoredOrder) {
  const platformFee = computePlatformFee(
    order.revenue,
    order.tags,
    order.ebayFeeRate,
    order.ebayAdsFeeRate,
    order.ebayFeesActual,
    order.ebayAdsFeeActual,
    order.amazonFeesActual,
    order.temuFeesActual,
    order.temuAdjustmentActual,
  );
  if (order.productCost == null || order.shippingLabelCost == null) {
    return { cost: null, profit: null, postage: order.shippingLabelCost };
  }
  const cost =
    (effectiveProductCost(order.productCost, order.tags) ?? 0) +
    (order.shippingLabelCost ?? 0) +
    (platformFee ?? 0);
  const profit = order.revenue - (order.refundAmount ?? 0) - cost;
  return { cost, profit, postage: order.shippingLabelCost };
}

async function main() {
  const supabase = createSupabaseAdmin();
  const rows: OrderRow[] = [];
  for (let from = 0; from < 20000; from += 1000) {
    const { data, error } = await supabase
      .from("orders")
      .select(
        "shopify_id, order_number, created_at, cancelled_at, financial_status, tags, temu_order_id, revenue, refund_amount, product_cost, shipping_label_cost, temu_fees_actual, temu_adjustment_actual, temu_payout_actual, temu_refund_actual, temu_settled_at, cost, profit",
      )
      .not("temu_order_id", "is", null)
      .gte("created_at", TEMU_PROFIT_CUTOFF_ISO)
      .order("created_at", { ascending: true })
      .range(from, from + 999);
    if (error) throw new Error(error.message);
    const page = (data ?? []) as OrderRow[];
    rows.push(...page);
    if (page.length < 1000) break;
  }

  const temuRows = rows.filter((row) =>
    (row.tags ?? "").toLowerCase().includes("temu"),
  );
  const index = await loadTemuSettlementProfitIndex(
    temuRows
      .map((row) => row.temu_order_id?.trim() ?? "")
      .filter(Boolean),
  );

  const orders = temuRows.map((row) => {
    const stored = stubOrder(row);
    const before = legacyFinancials(stored);
    const attached = applyTemuProfitInputs(stored, index);
    const after = computeOrderFinancials(attached);
    return {
      orderNumber: row.order_number,
      temuOrderId: row.temu_order_id,
      createdAt: row.created_at,
      cancelledAt: row.cancelled_at,
      financialStatus: row.financial_status,
      settled: Boolean(row.temu_settled_at) || Boolean(attached.temuSettlementPaymentExists),
      payout: attached.temuPayoutActual ?? null,
      settlementRefund: attached.temuSettlementRefund ?? 0,
      productCost: stored.productCost,
      storedPostage: stored.shippingLabelCost,
      storedCost: stored.cost,
      storedProfit: stored.profit,
      beforePostage: before.postage,
      beforeCost: before.cost,
      beforeProfit: before.profit,
      afterPostage: attached.temuPostageGross ?? null,
      afterCost: after.cost,
      afterProfit: after.profit,
      postageSource: attached.temuPostageSource ?? null,
      reason: attached.temuPostageReason ?? null,
      unclassified: Boolean(attached.temuPostageUnclassified),
    };
  });

  const shared = orders.filter(
    (row) =>
      row.temuOrderId === "PO-210-04775802819192220" ||
      row.temuOrderId === "PO-210-15770943253112220",
  );

  const summary = {
    cutoff: TEMU_PROFIT_CUTOFF_ISO,
    orderCount: orders.length,
    settledCount: orders.filter((row) => row.settled).length,
    unsettledCount: orders.filter((row) => !row.settled).length,
    blankAfter: orders.filter((row) => row.afterCost == null || row.afterProfit == null)
      .length,
    unclassifiedPostage: orders.filter((row) => row.unclassified).length,
    thirdPartySettled: orders.filter(
      (row) => row.settled && row.postageSource === "third_party_flat",
    ).length,
    profitChanged: orders.filter(
      (row) =>
        (row.beforeProfit ?? null) !== (row.afterProfit ?? null) ||
        (row.storedProfit ?? null) !== (row.afterProfit ?? null),
    ).length,
    sharedLabelOrders: shared,
    generatedAt: new Date().toISOString(),
    readOnly: true,
  };

  const outDir = path.join(process.cwd(), ".cursor", "temu-profit-fix");
  mkdirSync(outDir, { recursive: true });
  writeFileSync(
    path.join(outDir, "dry-run.json"),
    JSON.stringify({ summary, orders }, null, 2),
  );
  writeFileSync(
    path.join(outDir, "dry-run-summary.json"),
    JSON.stringify(summary, null, 2),
  );
  console.log(JSON.stringify(summary, null, 2));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
