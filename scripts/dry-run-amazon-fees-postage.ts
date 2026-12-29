import { config } from "dotenv";
config({ path: ".env.local", quiet: true });

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import {
  applyAmazonFinancialsToOrder,
  dedupeAmazonLabelTransactions,
  isAmazonOutboundLabelTransaction,
  rowToStoredOrder,
  snapshotAmazonOrderFinancials,
  type AmazonFinanceTransaction,
  type AmazonOrderFinancialsRow,
} from "../src/lib/amazon/sync-order-financials";
import { AMAZON_FEES_POSTAGE_CUTOFF } from "../src/lib/orders/amazon-fees-postage-cutoff";
import { resolveAmazonTrackerPostage } from "../src/lib/orders/amazon-profit";
import { getSalesChannel } from "../src/lib/orders/channel";
import { computeOrderFinancials } from "../src/lib/orders/financials";
import { effectiveProductCost } from "../src/lib/orders/product-cost-vat";
import { AMAZON_FEE_RATE } from "../src/lib/orders/platform-fees";
import { roundMoney } from "../src/lib/quickbooks/money";
import { createSupabaseAdmin } from "../src/lib/supabase/client";

const CUTOFF = AMAZON_FEES_POSTAGE_CUTOFF;
const OLDER = process.argv.includes("--older");
const OUT_DIR = path.join(process.cwd(), ".cursor", "amazon-fees-postage");
const AUDIT_PATH = path.join(OUT_DIR, "amazon-transactions-audit.json");
const FILE_PREFIX = OLDER ? "older-before-27-jun-" : "";

type LiveOrderRow = {
  shopify_id: number;
  order_number: string;
  amazon_order_id: string | null;
  created_at: string;
  tags: string | null;
  revenue: number | string;
  refund_amount: number | string | null;
  product_cost: number | string | null;
  shipping_label_cost: number | string | null;
  shipping_label_gid: string | null;
  amazon_fees_actual: number | string | null;
  amazon_ads_fee_actual: number | string | null;
  amazon_fees_synced_at: string | null;
  cost: number | string | null;
  profit: number | string | null;
  cancelled_at: string | null;
  financial_status: string | null;
  fulfillment_status: string | null;
  tracking_numbers: string[] | null;
  shipment_status: string | null;
};

type PostedOrderRow = {
  channel: string;
  marketplace_order_id: string;
  entry_kind: string;
  shopify_id: number | null;
  order_number: string | null;
  postage: number | string | null;
};

type PostageGroup =
  | "amazon_label"
  | "flat_2_69"
  | "fba"
  | "blank"
  | "kept_shopify_manual";

type DryRunRow = {
  shopifyId: number;
  orderNumber: string;
  amazonOrderId: string | null;
  createdAt: string;
  tags: string | null;
  duplicate: boolean;
  fba: boolean;
  revenue: number;
  productCost: number | null;
  feeBefore: number | null;
  feeAfter: number | null;
  feeStatus: "released" | "deferred" | "none";
  postageBefore: number | null;
  postageAfter: number | null;
  postageSource: string | null;
  postageGroup: PostageGroup;
  amazonLabelAmount: number | null;
  amazonLabelStatus: string | null;
  returnPostage: number | null;
  returnLabelStatus: string | null;
  costBefore: number | null;
  costAfter: number | null;
  profitBefore: number | null;
  profitAfter: number | null;
  change: boolean;
  amazonFeesActualBefore: number | null;
  amazonAdsFeeActualBefore: number | null;
  amazonFeesActualAfter: number | null;
  amazonAdsFeeActualAfter: number | null;
  amazonFeesDeferredAfter: number | null;
  amazonAdsFeeDeferredAfter: number | null;
  amazonFeeStatusAfter: string | null;
  amazonLabelCostAfter: number | null;
  amazonLabelStatusAfter: string | null;
  amazonFbaAfter: boolean | null;
  amazonReturnLabelCostAfter: number | null;
  amazonReturnLabelStatusAfter: string | null;
  shippingLabelCostAfter: number | null;
};

function num(value: number | string | null | undefined): number | null {
  if (value == null || value === "") return null;
  const amount = Number(value);
  return Number.isFinite(amount) ? amount : null;
}

function csvEscape(value: unknown): string {
  const text = value == null ? "" : String(value);
  if (/[",\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

function sqlLiteral(value: string | number | boolean | null): string {
  if (value == null) return "null";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  return `'${value.replace(/'/g, "''")}'`;
}

function sqlGuard(column: string, value: string | number | boolean | null): string {
  return `${column} is not distinct from ${sqlLiteral(value)}`;
}

function postageGroup(source: string | null): PostageGroup {
  if (source === "amazon_label" || source === "amazon_label_deferred") {
    return "amazon_label";
  }
  if (source === "flat_2_69") return "flat_2_69";
  if (source === "fba") return "fba";
  if (source === "shopify_label" || source === "manual") {
    return "kept_shopify_manual";
  }
  return "blank";
}

function todayAmazonFinancials(row: LiveOrderRow): {
  fee: number | null;
  postage: number | null;
  cost: number | null;
  profit: number | null;
} {
  const revenue = num(row.revenue) ?? 0;
  const refund = num(row.refund_amount) ?? 0;
  const productCost = num(row.product_cost);
  const postage = num(row.shipping_label_cost);
  const actual = num(row.amazon_fees_actual);
  const fee = actual != null ? actual : revenue * AMAZON_FEE_RATE;
  if (productCost == null || postage == null) {
    return { fee, postage, cost: null, profit: null };
  }
  const cost = roundMoney(
    (effectiveProductCost(productCost, row.tags) ?? 0) + postage + fee,
  );
  const profit = roundMoney(revenue - refund - cost);
  return { fee: roundMoney(fee), postage, cost, profit };
}

function toFinancialsRow(row: LiveOrderRow): AmazonOrderFinancialsRow {
  return {
    shopifyId: row.shopify_id,
    orderNumber: row.order_number,
    createdAt: row.created_at,
    tags: row.tags,
    amazonOrderId: row.amazon_order_id,
    revenue: num(row.revenue) ?? 0,
    refundAmount: num(row.refund_amount) ?? 0,
    productCost: num(row.product_cost),
    productCostManual: false,
    shippingLabelCost: num(row.shipping_label_cost),
    shippingLabelGid: row.shipping_label_gid,
    cancelledAt: row.cancelled_at,
    financialStatus: row.financial_status ?? "paid",
    fulfillmentStatus: row.fulfillment_status,
    trackingNumbers: row.tracking_numbers ?? [],
    shipmentStatus: row.shipment_status,
    amazonFeesActual: num(row.amazon_fees_actual),
    amazonAdsFeeActual: num(row.amazon_ads_fee_actual),
    amazonFeesSyncedAt: row.amazon_fees_synced_at,
    amazonFeesDeferred: null,
    amazonAdsFeeDeferred: null,
    amazonFeeStatus: num(row.amazon_fees_actual) != null ? "released" : null,
    amazonFeesDeferredSyncedAt: null,
    amazonLabelCost: null,
    amazonLabelStatus: null,
    amazonLabelSyncedAt: null,
    amazonPostageSource: null,
    amazonFba: null,
    amazonReturnLabelCost: null,
    amazonReturnLabelStatus: null,
    cost: num(row.cost),
    profit: num(row.profit),
    ignoreAmazonFeesPostageCutoff: OLDER,
  };
}

function outboundLabelFullyReversed(
  amazonOrderId: string,
  transactions: AmazonFinanceTransaction[],
): boolean {
  const labels = dedupeAmazonLabelTransactions(
    transactions.filter(
      (transaction) =>
        transaction.relatedIdentifiers?.some(
          (item) =>
            item.relatedIdentifierName === "ORDER_ID" &&
            item.relatedIdentifierValue?.trim() === amazonOrderId,
        ),
    ),
  ).filter(isAmazonOutboundLabelTransaction);
  if (!labels.length) return false;
  let signedTotal = 0;
  let sawLabel = false;
  for (const label of labels) {
    const signed = Number(label.totalAmount?.currencyAmount);
    if (!Number.isFinite(signed) || signed === 0) continue;
    sawLabel = true;
    signedTotal += signed;
  }
  if (!sawLabel) return false;
  return roundMoney(Math.max(0, -signedTotal)) <= 0;
}

function loadAuditTransactions(): AmazonFinanceTransaction[] {
  const parsed = JSON.parse(readFileSync(AUDIT_PATH, "utf8")) as {
    transactions?: AmazonFinanceTransaction[];
  };
  if (!Array.isArray(parsed.transactions)) {
    throw new Error(
      "Existing Amazon audit file is missing transactions. Refusing to download Amazon history.",
    );
  }
  return parsed.transactions;
}

async function loadAmazonOrders(): Promise<LiveOrderRow[]> {
  const supabase = createSupabaseAdmin();
  const rows: LiveOrderRow[] = [];
  for (let from = 0; from < 50000; from += 1000) {
    let query = supabase
      .from("orders")
      .select(
        "shopify_id, order_number, amazon_order_id, created_at, tags, revenue, refund_amount, product_cost, shipping_label_cost, shipping_label_gid, amazon_fees_actual, amazon_ads_fee_actual, amazon_fees_synced_at, cost, profit, cancelled_at, financial_status, fulfillment_status, tracking_numbers, shipment_status",
      )
      .order("created_at", { ascending: true })
      .range(from, from + 999);
    query = OLDER ? query.lt("created_at", CUTOFF) : query.gte("created_at", CUTOFF);
    const { data, error } = await query;
    if (error) throw new Error(error.message);
    const page = (data ?? []) as LiveOrderRow[];
    for (const row of page) {
      const amazon =
        getSalesChannel(row.tags) === "Amazon" || Boolean(row.amazon_order_id?.trim());
      if (amazon) rows.push(row);
    }
    if (page.length < 1000) break;
  }
  return rows;
}

async function loadPostedAmazonOrders(): Promise<PostedOrderRow[]> {
  const supabase = createSupabaseAdmin();
  const rows: PostedOrderRow[] = [];
  for (let from = 0; from < 50000; from += 1000) {
    const { data, error } = await supabase
      .from("quickbooks_posted_orders")
      .select(
        "channel, marketplace_order_id, entry_kind, shopify_id, order_number, postage",
      )
      .eq("channel", "amazon")
      .range(from, from + 999);
    if (error) throw new Error(error.message);
    const page = (data ?? []) as PostedOrderRow[];
    rows.push(...page);
    if (page.length < 1000) break;
  }
  return rows;
}

function changed(row: DryRunRow): boolean {
  return (
    row.feeBefore !== row.feeAfter ||
    row.postageBefore !== row.postageAfter ||
    row.costBefore !== row.costAfter ||
    row.profitBefore !== row.profitAfter ||
    row.amazonFeesActualBefore !== row.amazonFeesActualAfter ||
    row.postageBefore !== row.shippingLabelCostAfter ||
    (row.returnPostage ?? 0) !== 0
  );
}

function groupSummary(rows: DryRunRow[], group: PostageGroup) {
  const matched = rows.filter((row) => row.postageGroup === group);
  const profitBefore = matched.reduce((sum, row) => sum + (row.profitBefore ?? 0), 0);
  const profitAfter = matched.reduce((sum, row) => sum + (row.profitAfter ?? 0), 0);
  return {
    count: matched.length,
    postageBeforeTotal: roundMoney(
      matched.reduce((sum, row) => sum + (row.postageBefore ?? 0), 0),
    ),
    postageAfterTotal: roundMoney(
      matched.reduce((sum, row) => sum + (row.postageAfter ?? 0), 0),
    ),
    profitBeforeTotal: roundMoney(profitBefore),
    profitAfterTotal: roundMoney(profitAfter),
    profitEffect: roundMoney(profitAfter - profitBefore),
    profitBlankAfter: matched.filter((row) => row.profitAfter == null).length,
    orders: matched.map((row) => row.orderNumber),
  };
}

async function main() {
  const orders = await loadAmazonOrders();
  const idCounts = new Map<string, number>();
  for (const order of orders) {
    const id = order.amazon_order_id?.trim();
    if (!id) continue;
    idCounts.set(id, (idCounts.get(id) ?? 0) + 1);
  }

  console.log(
    JSON.stringify({
      stage: "orders-loaded",
      amazonRows: orders.length,
      uniqueAmazonOrderIds: idCounts.size,
    }),
  );

  const transactions = loadAuditTransactions();
  console.log(
    JSON.stringify({
      stage: "amazon-audit-loaded",
      source: AUDIT_PATH,
      transactions: transactions.length,
      downloadedFromAmazon: false,
    }),
  );

  const snapshots = new Map(
    [...idCounts.keys()].map((amazonOrderId) => [
      amazonOrderId,
      snapshotAmazonOrderFinancials(amazonOrderId, transactions),
    ]),
  );
  const syncedAt = new Date().toISOString();

  const dryRows: DryRunRow[] = orders.map((order) => {
    const before = todayAmazonFinancials(order);
    const amazonOrderId = order.amazon_order_id?.trim() || null;
    const snapshot = amazonOrderId ? snapshots.get(amazonOrderId) ?? null : null;
    const applied = applyAmazonFinancialsToOrder(
      toFinancialsRow(order),
      snapshot,
      syncedAt,
    );
    const stored = rowToStoredOrder(applied);
    const postage = resolveAmazonTrackerPostage(stored);
    const after = computeOrderFinancials(stored);
    const feeStatus =
      applied.amazonFeesActual != null
        ? "released"
        : applied.amazonFeesDeferred != null
          ? "deferred"
          : "none";
    const row: DryRunRow = {
      shopifyId: order.shopify_id,
      orderNumber: order.order_number,
      amazonOrderId,
      createdAt: order.created_at,
      tags: order.tags,
      duplicate: Boolean(amazonOrderId && (idCounts.get(amazonOrderId) ?? 0) > 1),
      fba: Boolean(applied.amazonFba),
      revenue: num(order.revenue) ?? 0,
      productCost: num(order.product_cost),
      feeBefore: before.fee == null ? null : roundMoney(before.fee),
      feeAfter: after.platformFee == null ? null : roundMoney(after.platformFee),
      feeStatus,
      postageBefore: before.postage,
      postageAfter: postage.postage,
      postageSource: postage.source,
      postageGroup: postageGroup(postage.source),
      amazonLabelAmount: applied.amazonLabelCost,
      amazonLabelStatus: applied.amazonLabelStatus,
      returnPostage: applied.amazonReturnLabelCost,
      returnLabelStatus: applied.amazonReturnLabelStatus,
      costBefore: before.cost,
      costAfter: after.cost == null ? null : roundMoney(after.cost),
      profitBefore: before.profit,
      profitAfter: after.profit == null ? null : roundMoney(after.profit),
      change: false,
      amazonFeesActualBefore: num(order.amazon_fees_actual),
      amazonAdsFeeActualBefore: num(order.amazon_ads_fee_actual),
      amazonFeesActualAfter: applied.amazonFeesActual,
      amazonAdsFeeActualAfter: applied.amazonAdsFeeActual,
      amazonFeesDeferredAfter: applied.amazonFeesDeferred,
      amazonAdsFeeDeferredAfter: applied.amazonAdsFeeDeferred,
      amazonFeeStatusAfter: applied.amazonFeeStatus,
      amazonLabelCostAfter: applied.amazonLabelCost,
      amazonLabelStatusAfter: applied.amazonLabelStatus,
      amazonFbaAfter: applied.amazonFba,
      amazonReturnLabelCostAfter: applied.amazonReturnLabelCost,
      amazonReturnLabelStatusAfter: applied.amazonReturnLabelStatus,
      shippingLabelCostAfter: applied.shippingLabelCost,
    };
    row.change = changed(row);
    return row;
  });

  const posted = await loadPostedAmazonOrders();
  const dryByAmazonId = new Map<string, DryRunRow[]>();
  for (const row of dryRows) {
    if (!row.amazonOrderId) continue;
    const list = dryByAmazonId.get(row.amazonOrderId) ?? [];
    list.push(row);
    dryByAmazonId.set(row.amazonOrderId, list);
  }
  const postedPostageDiffs = posted
    .filter((row) => row.entry_kind === "sale")
    .flatMap((row) => {
      const matches = dryByAmazonId.get(row.marketplace_order_id) ?? [];
      return matches
        .filter((match) => {
          const postedPostage = num(row.postage);
          const nextPostage = match.postageAfter;
          if (postedPostage == null && nextPostage == null) return false;
          if (postedPostage == null || nextPostage == null) return true;
          return Math.abs(postedPostage - nextPostage) >= 0.001;
        })
        .map((match) => ({
          orderNumber: match.orderNumber,
          amazonOrderId: match.amazonOrderId,
          postedPostage: num(row.postage),
          newPostage: match.postageAfter,
          postageSource: match.postageSource,
          qbDocHint: row.order_number,
        }));
    });

  mkdirSync(OUT_DIR, { recursive: true });
  const header = [
    "shopify_id",
    "order_number",
    "amazon_order_id",
    "created_at",
    "tags",
    "duplicate",
    "fba",
    "revenue",
    "product_cost",
    "fee_before",
    "fee_after",
    "fee_status",
    "postage_before",
    "postage_after",
    "postage_source",
    "postage_group",
    "amazon_label_amount",
    "amazon_label_status",
    "return_postage",
    "return_label_status",
    "cost_before",
    "cost_after",
    "profit_before",
    "profit_after",
    "change",
  ];
  const csv = [
    header.join(","),
    ...dryRows.map((row) =>
      [
        row.shopifyId,
        row.orderNumber,
        row.amazonOrderId,
        row.createdAt,
        row.tags,
        row.duplicate,
        row.fba,
        row.revenue,
        row.productCost,
        row.feeBefore,
        row.feeAfter,
        row.feeStatus,
        row.postageBefore,
        row.postageAfter,
        row.postageSource,
        row.postageGroup,
        row.amazonLabelAmount,
        row.amazonLabelStatus,
        row.returnPostage,
        row.returnLabelStatus,
        row.costBefore,
        row.costAfter,
        row.profitBefore,
        row.profitAfter,
        row.change,
      ]
        .map(csvEscape)
        .join(","),
    ),
  ].join("\n");
  writeFileSync(path.join(OUT_DIR, `${FILE_PREFIX}dry-run.csv`), csv);

  const changedRows = dryRows.filter((row) => row.change);
  const duplicates = [...idCounts.entries()]
    .filter(([, count]) => count > 1)
    .map(([amazonOrderId, count]) => ({
      amazonOrderId,
      count,
      orders: dryRows
        .filter((row) => row.amazonOrderId === amazonOrderId)
        .map((row) => row.orderNumber),
    }));

  const keptSeparately = dryRows
    .filter((row) => row.postageGroup === "kept_shopify_manual")
    .map((row) => ({
      orderNumber: row.orderNumber,
      amazonOrderId: row.amazonOrderId,
      postageBefore: row.postageBefore,
      postageAfter: row.postageAfter,
      postageSource: row.postageSource,
    }));

  const summary = {
    generatedAt: syncedAt,
    readOnly: true,
    cutoff: CUTOFF,
    amazonHistoryDownloaded: false,
    amazonAuditFile: ".cursor/amazon-fees-postage/amazon-transactions-audit.json",
    amazonRows: dryRows.length,
    uniqueAmazonOrderIds: idCounts.size,
    duplicatePairs: duplicates,
    fbaOrders: dryRows.filter((row) => row.fba).map((row) => row.orderNumber),
    feeReleased: dryRows.filter((row) => row.feeStatus === "released").length,
    feeDeferred: dryRows.filter((row) => row.feeStatus === "deferred").length,
    feeNone: dryRows.filter((row) => row.feeStatus === "none").length,
    changedRows: changedRows.length,
    profitBlankAfter: dryRows.filter((row) => row.profitAfter == null).length,
    feeBeforeTotal: roundMoney(
      dryRows.reduce((sum, row) => sum + (row.feeBefore ?? 0), 0),
    ),
    feeAfterTotal: roundMoney(
      dryRows.reduce((sum, row) => sum + (row.feeAfter ?? 0), 0),
    ),
    postageBeforeTotal: roundMoney(
      dryRows.reduce((sum, row) => sum + (row.postageBefore ?? 0), 0),
    ),
    postageAfterTotal: roundMoney(
      dryRows.reduce((sum, row) => sum + (row.postageAfter ?? 0), 0),
    ),
    profitBeforeTotal: roundMoney(
      dryRows.reduce((sum, row) => sum + (row.profitBefore ?? 0), 0),
    ),
    profitAfterTotal: roundMoney(
      dryRows.reduce((sum, row) => sum + (row.profitAfter ?? 0), 0),
    ),
    returnPostageBeforeTotal: 0,
    returnPostageAfterTotal: roundMoney(
      dryRows.reduce((sum, row) => sum + (row.returnPostage ?? 0), 0),
    ),
    returnPostageOrders: dryRows
      .filter((row) => (row.returnPostage ?? 0) > 0)
      .map((row) => ({
        orderNumber: row.orderNumber,
        amazonOrderId: row.amazonOrderId,
        outboundPostage: row.postageAfter,
        postageSource: row.postageSource,
        returnPostage: row.returnPostage,
      })),
    outboundLabelNetsToZero: dryRows
      .filter((row) =>
        row.amazonOrderId
          ? outboundLabelFullyReversed(row.amazonOrderId, transactions)
          : false,
      )
      .map((row) => row.orderNumber),
    profitBothBeforeAndAfter: {
      count: dryRows.filter(
        (row) => row.profitBefore != null && row.profitAfter != null,
      ).length,
      profitBeforeTotal: roundMoney(
        dryRows
          .filter((row) => row.profitBefore != null && row.profitAfter != null)
          .reduce((sum, row) => sum + (row.profitBefore ?? 0), 0),
      ),
      profitAfterTotal: roundMoney(
        dryRows
          .filter((row) => row.profitBefore != null && row.profitAfter != null)
          .reduce((sum, row) => sum + (row.profitAfter ?? 0), 0),
      ),
    },
    profitBlankBefore: dryRows.filter((row) => row.profitBefore == null).length,
    profitUp: dryRows.filter(
      (row) =>
        row.profitBefore != null &&
        row.profitAfter != null &&
        row.profitAfter - row.profitBefore > 0.001,
    ).length,
    profitDown: dryRows.filter(
      (row) =>
        row.profitBefore != null &&
        row.profitAfter != null &&
        row.profitBefore - row.profitAfter > 0.001,
    ).length,
    newLosses: dryRows
      .filter(
        (row) =>
          (row.profitBefore == null || row.profitBefore >= 0) &&
          row.profitAfter != null &&
          row.profitAfter < 0,
      )
      .map((row) => row.orderNumber),
    saved224Orders: dryRows
      .filter(
        (row) =>
          row.postageBefore != null && Math.abs(row.postageBefore - 2.24) < 0.001,
      )
      .map((row) => ({
        orderNumber: row.orderNumber,
        postageBefore: row.postageBefore,
        postageAfter: row.postageAfter,
        postageSource: row.postageSource,
      })),
    postageGroups: {
      amazon_label: groupSummary(dryRows, "amazon_label"),
      flat_2_69: groupSummary(dryRows, "flat_2_69"),
      fba: groupSummary(dryRows, "fba"),
      blank: groupSummary(dryRows, "blank"),
      kept_shopify_manual: groupSummary(dryRows, "kept_shopify_manual"),
    },
    keptShopifyOrManual: keptSeparately,
    postedPostageDiffs,
    postedAmazonSaleRowsRead: posted.filter((row) => row.entry_kind === "sale")
      .length,
    transactions: transactions.length,
  };
  writeFileSync(
    path.join(OUT_DIR, OLDER ? "older-before-27-jun-summary.json" : "summary.json"),
    JSON.stringify(summary, null, 2),
  );

  const correction = [
    OLDER
      ? "-- Proposed older Amazon fees and postage correction. Do not run. Not to be run."
      : "-- Proposed Amazon fees and postage correction. Do not run from this dry run.",
    "begin;",
    ...changedRows.map((row) => {
      return [
        "update public.orders set",
        `  amazon_fees_actual = ${sqlLiteral(row.amazonFeesActualAfter)},`,
        `  amazon_ads_fee_actual = ${sqlLiteral(row.amazonAdsFeeActualAfter)},`,
        `  amazon_fees_deferred = ${sqlLiteral(row.amazonFeesDeferredAfter)},`,
        `  amazon_ads_fee_deferred = ${sqlLiteral(row.amazonAdsFeeDeferredAfter)},`,
        `  amazon_fee_status = ${sqlLiteral(row.amazonFeeStatusAfter)},`,
        `  amazon_label_cost = ${sqlLiteral(row.amazonLabelCostAfter)},`,
        `  amazon_label_status = ${sqlLiteral(row.amazonLabelStatusAfter)},`,
        `  amazon_postage_source = ${sqlLiteral(row.postageSource)},`,
        `  amazon_fba = ${sqlLiteral(row.amazonFbaAfter)},`,
        `  amazon_return_label_cost = ${sqlLiteral(row.amazonReturnLabelCostAfter)},`,
        `  amazon_return_label_status = ${sqlLiteral(row.amazonReturnLabelStatusAfter)},`,
        `  shipping_label_cost = ${sqlLiteral(row.shippingLabelCostAfter)},`,
        `  cost = ${sqlLiteral(row.costAfter == null ? null : roundMoney(row.costAfter))},`,
        `  profit = ${sqlLiteral(row.profitAfter == null ? null : roundMoney(row.profitAfter))}`,
        `where shopify_id = ${row.shopifyId}`,
        `  and ${sqlGuard("amazon_fees_actual", row.amazonFeesActualBefore)}`,
        `  and ${sqlGuard("shipping_label_cost", row.postageBefore)}`,
        `  and ${sqlGuard("cost", row.costBefore)}`,
        `  and ${sqlGuard("profit", row.profitBefore)};`,
      ].join("\n");
    }),
    "commit;",
    "",
  ].join("\n");
  writeFileSync(
    path.join(OUT_DIR, `${FILE_PREFIX}correction.sql`),
    correction,
  );

  const rollback = [
    OLDER
      ? "-- Proposed rollback of the older Amazon fees and postage correction. Do not run. Not to be run."
      : "-- Proposed rollback of the Amazon fees and postage correction. Do not run from this dry run.",
    "begin;",
    ...changedRows.map((row) => {
      return [
        "update public.orders set",
        `  amazon_fees_actual = ${sqlLiteral(row.amazonFeesActualBefore)},`,
        `  amazon_ads_fee_actual = ${sqlLiteral(row.amazonAdsFeeActualBefore)},`,
        `  amazon_fees_deferred = null,`,
        `  amazon_ads_fee_deferred = null,`,
        `  amazon_fee_status = null,`,
        `  amazon_label_cost = null,`,
        `  amazon_label_status = null,`,
        `  amazon_postage_source = null,`,
        `  amazon_fba = null,`,
        `  amazon_return_label_cost = null,`,
        `  amazon_return_label_status = null,`,
        `  shipping_label_cost = ${sqlLiteral(row.postageBefore)},`,
        `  cost = ${sqlLiteral(row.costBefore)},`,
        `  profit = ${sqlLiteral(row.profitBefore)}`,
        `where shopify_id = ${row.shopifyId}`,
        `  and ${sqlGuard("amazon_fees_actual", row.amazonFeesActualAfter)}`,
        `  and ${sqlGuard("shipping_label_cost", row.shippingLabelCostAfter)};`,
      ].join("\n");
    }),
    "commit;",
    "",
  ].join("\n");
  writeFileSync(path.join(OUT_DIR, `${FILE_PREFIX}rollback.sql`), rollback);

  const postedCsv = [
    "order_number,amazon_order_id,posted_postage,new_postage,postage_source",
    ...postedPostageDiffs.map((row) =>
      [
        row.orderNumber,
        row.amazonOrderId,
        row.postedPostage,
        row.newPostage,
        row.postageSource,
      ]
        .map(csvEscape)
        .join(","),
    ),
  ].join("\n");
  if (!OLDER) {
    writeFileSync(path.join(OUT_DIR, "posted-postage-diffs.csv"), postedCsv);
  }

  console.log(
    JSON.stringify(
      {
        ...summary,
        postageGroups: Object.fromEntries(
          Object.entries(summary.postageGroups).map(([key, value]) => [
            key,
            { ...value, orders: value.orders.length },
          ]),
        ),
        postedPostageDiffs: postedPostageDiffs.length,
        keptShopifyOrManual: keptSeparately.length,
      },
      null,
      2,
    ),
  );
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
