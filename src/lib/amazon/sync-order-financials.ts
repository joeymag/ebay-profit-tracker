import { amazonFetch, AmazonApiError } from "@/lib/amazon/client";
import { getAmazonConfig } from "@/lib/amazon/config";
import {
  extractAmazonFeeLinesForTest,
  type AmazonFeeLine,
} from "@/lib/amazon/monthly-fees";
import {
  AMAZON_FEES_POSTAGE_CUTOFF,
  isAmazonFeesPostageInScope,
} from "@/lib/orders/amazon-fees-postage-cutoff";
import {
  AMAZON_OLD_DEFAULT_POSTAGE_EX_VAT,
  AMAZON_OLD_STANDARD_POSTAGE,
  decideAmazonPostage,
} from "@/lib/orders/amazon-profit";
import { getSalesChannel } from "@/lib/orders/channel";
import { withComputedFinancials } from "@/lib/orders/financials";
import type { StoredOrder } from "@/lib/orders/types";
import { recordPipelineFailure } from "@/lib/pipeline/failure-store";
import { roundMoney } from "@/lib/quickbooks/money";
import { createSupabaseAdmin } from "@/lib/supabase/client";
import { isSupabaseConfigured } from "@/lib/supabase/config";

export const AMAZON_FINANCIALS_DELAY_MS = 2100;
export const AMAZON_FINANCIALS_TIME_BUDGET_MS = 35_000;
export const AMAZON_FINANCIALS_CRON_BUDGET_MS = 15_000;
export const AMAZON_FINANCIALS_CRON_SKIP_AFTER_MS = 270_000;
export const AMAZON_FINANCIALS_SAVE_RESERVE_MS = 4_000;
export const AMAZON_FINANCIALS_NO_FEE_COOLDOWN_MS = 15 * 60 * 1000;
export const AMAZON_FINANCIALS_DEFERRED_OR_RECENT_COOLDOWN_MS = 60 * 60 * 1000;
export const AMAZON_FINANCIALS_SETTLED_COOLDOWN_MS = 24 * 60 * 60 * 1000;
const WINDOW_DAYS = 14;
const RECENT_ORDER_DAYS = 21;
const ORDER_TRANSACTION_PAGE_LIMIT = 10;

type Money = {
  currencyAmount?: number;
  currencyCode?: string;
};

export type AmazonFinanceTransaction = {
  transactionId?: string;
  transactionType?: string;
  transactionStatus?: string;
  description?: string;
  postedDate?: string;
  totalAmount?: Money;
  relatedIdentifiers?: Array<{
    relatedIdentifierName?: string;
    relatedIdentifierValue?: string;
  }>;
  breakdowns?: unknown[];
  items?: unknown[];
};

type TransactionsResponse = {
  nextToken?: string;
  transactions?: AmazonFinanceTransaction[];
  payload?: {
    nextToken?: string;
    transactions?: AmazonFinanceTransaction[];
  };
};

export type AmazonOrderFinancialSnapshot = {
  amazonOrderId: string;
  releasedFees: number | null;
  releasedAdsFee: number | null;
  deferredFees: number | null;
  deferredAdsFee: number | null;
  feeStatus: "deferred" | "released" | null;
  labelCost: number | null;
  labelStatus: "deferred" | "released" | null;
  returnLabelCost: number | null;
  returnLabelStatus: "deferred" | "released" | null;
  fba: boolean;
};

export type AmazonOrderFinancialsRow = {
  shopifyId: number;
  orderNumber: string;
  createdAt: string;
  tags: string | null;
  amazonOrderId: string | null;
  revenue: number;
  refundAmount: number;
  productCost: number | null;
  productCostManual: boolean;
  shippingLabelCost: number | null;
  shippingLabelGid: string | null;
  cancelledAt: string | null;
  financialStatus: string;
  fulfillmentStatus: string | null;
  trackingNumbers: string[];
  shipmentStatus: string | null;
  amazonFeesActual: number | null;
  amazonAdsFeeActual: number | null;
  amazonFeesSyncedAt: string | null;
  amazonFeesDeferred: number | null;
  amazonAdsFeeDeferred: number | null;
  amazonFeeStatus: "deferred" | "released" | null;
  amazonFeesDeferredSyncedAt: string | null;
  amazonLabelCost: number | null;
  amazonLabelStatus: "deferred" | "released" | null;
  amazonLabelSyncedAt: string | null;
  amazonPostageSource: StoredOrder["amazonPostageSource"];
  amazonFba: boolean | null;
  amazonReturnLabelCost: number | null;
  amazonReturnLabelStatus: "deferred" | "released" | null;
  cost: number | null;
  profit: number | null;
  ignoreAmazonFeesPostageCutoff?: boolean;
};

export type AppliedAmazonFinancials = AmazonOrderFinancialsRow & {
  changed: boolean;
};

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function statusRank(status: string | undefined): number {
  switch (status?.trim().toUpperCase()) {
    case "RELEASED":
      return 3;
    case "DEFERRED_RELEASED":
      return 2;
    case "DEFERRED":
      return 1;
    default:
      return 0;
  }
}

function isReleasedStatus(status: string | undefined): boolean {
  const value = status?.trim().toUpperCase();
  return value === "RELEASED" || value === "DEFERRED_RELEASED";
}

export function amazonTransactionOrderId(
  transaction: AmazonFinanceTransaction,
): string | null {
  return (
    transaction.relatedIdentifiers
      ?.find((item) => item.relatedIdentifierName === "ORDER_ID")
      ?.relatedIdentifierValue?.trim() || null
  );
}

function isShipmentTransaction(transaction: AmazonFinanceTransaction): boolean {
  return (transaction.transactionType ?? "").trim() === "Shipment";
}

function isRefundTransaction(transaction: AmazonFinanceTransaction): boolean {
  return (transaction.transactionType ?? "").trim() === "Refund";
}

export function isAmazonReturnLabelTransaction(
  transaction: AmazonFinanceTransaction,
): boolean {
  return /labmanlabelreturn/i.test(transaction.description ?? "");
}

export function isAmazonOutboundLabelTransaction(
  transaction: AmazonFinanceTransaction,
): boolean {
  if (isAmazonReturnLabelTransaction(transaction)) return false;
  const description = (transaction.description ?? "").trim();
  return /labmanlabelpurchase|labmanlabelchargeback|labmanlabelrefund/i.test(
    description,
  );
}

export function isAmazonLabelTransaction(
  transaction: AmazonFinanceTransaction,
): boolean {
  return (
    isAmazonOutboundLabelTransaction(transaction) ||
    isAmazonReturnLabelTransaction(transaction)
  );
}

function labelSignedAmount(transaction: AmazonFinanceTransaction): number | null {
  const total = Number(transaction.totalAmount?.currencyAmount);
  if (!Number.isFinite(total) || total === 0) return null;
  return total;
}

function preferTransaction(
  current: AmazonFinanceTransaction,
  next: AmazonFinanceTransaction,
): AmazonFinanceTransaction {
  const nextRank = statusRank(next.transactionStatus);
  const prevRank = statusRank(current.transactionStatus);
  if (nextRank > prevRank) return next;
  if (
    nextRank === prevRank &&
    (next.postedDate || "") > (current.postedDate || "")
  ) {
    return next;
  }
  return current;
}

/** Keep one shipment copy per order; prefer released over deferred. */
export function dedupeAmazonShipmentTransactions(
  transactions: AmazonFinanceTransaction[],
): AmazonFinanceTransaction[] {
  const keyed = new Map<string, AmazonFinanceTransaction>();
  const passthrough: AmazonFinanceTransaction[] = [];

  for (const transaction of transactions) {
    if (!isShipmentTransaction(transaction) || isRefundTransaction(transaction)) {
      passthrough.push(transaction);
      continue;
    }
    const orderId = amazonTransactionOrderId(transaction);
    if (!orderId) {
      passthrough.push(transaction);
      continue;
    }
    const existing = keyed.get(orderId);
    keyed.set(
      orderId,
      existing ? preferTransaction(existing, transaction) : transaction,
    );
  }

  return [...keyed.values(), ...passthrough];
}

function labelDedupeKey(transaction: AmazonFinanceTransaction): string | null {
  const orderId = amazonTransactionOrderId(transaction);
  if (!orderId) return null;
  const amount = labelSignedAmount(transaction);
  const description = (transaction.description ?? transaction.transactionType ?? "")
    .trim()
    .toLowerCase();
  return `${orderId}|${description}|${amount == null ? "" : Math.abs(amount).toFixed(2)}`;
}

export function dedupeAmazonLabelTransactions(
  transactions: AmazonFinanceTransaction[],
): AmazonFinanceTransaction[] {
  const keyed = new Map<string, AmazonFinanceTransaction>();
  const passthrough: AmazonFinanceTransaction[] = [];

  for (const transaction of transactions) {
    if (!isAmazonLabelTransaction(transaction)) {
      passthrough.push(transaction);
      continue;
    }
    const key = labelDedupeKey(transaction);
    if (!key) {
      passthrough.push(transaction);
      continue;
    }
    const existing = keyed.get(key);
    keyed.set(
      key,
      existing ? preferTransaction(existing, transaction) : transaction,
    );
  }

  return [...keyed.values(), ...passthrough];
}

function feeTotals(lines: AmazonFeeLine[]): { fees: number; adsFee: number } {
  let fees = 0;
  let adsFee = 0;
  for (const line of lines) {
    fees += line.amount;
    if (line.category === "Advertising") adsFee += line.amount;
  }
  return { fees: roundMoney(fees), adsFee: roundMoney(adsFee) };
}

function hasFbaFulfilmentFee(lines: AmazonFeeLine[]): boolean {
  return lines.some((line) => line.category === "FBA fulfilment");
}

export function snapshotAmazonOrderFinancials(
  amazonOrderId: string,
  transactions: AmazonFinanceTransaction[],
): AmazonOrderFinancialSnapshot {
  const forOrder = transactions.filter(
    (transaction) => amazonTransactionOrderId(transaction) === amazonOrderId,
  );
  const shipments = dedupeAmazonShipmentTransactions(forOrder).filter(
    (transaction) =>
      isShipmentTransaction(transaction) && !isRefundTransaction(transaction),
  );

  let releasedFees: number | null = null;
  let releasedAdsFee: number | null = null;
  let deferredFees: number | null = null;
  let deferredAdsFee: number | null = null;
  let fba = false;

  for (const shipment of shipments) {
    const includeDeferred = !isReleasedStatus(shipment.transactionStatus);
    const lines = extractAmazonFeeLinesForTest(
      shipment as Parameters<typeof extractAmazonFeeLinesForTest>[0],
      { includeDeferred },
    );
    if (!lines.length) continue;
    if (hasFbaFulfilmentFee(lines)) fba = true;
    const totals = feeTotals(lines);
    if (isReleasedStatus(shipment.transactionStatus)) {
      releasedFees = roundMoney((releasedFees ?? 0) + totals.fees);
      releasedAdsFee = roundMoney((releasedAdsFee ?? 0) + totals.adsFee);
    } else if (
      (shipment.transactionStatus ?? "").trim().toUpperCase() === "DEFERRED"
    ) {
      deferredFees = roundMoney((deferredFees ?? 0) + totals.fees);
      deferredAdsFee = roundMoney((deferredAdsFee ?? 0) + totals.adsFee);
    }
  }

  const labels = dedupeAmazonLabelTransactions(forOrder);
  const outbound = sumAmazonLabelGroup(
    labels.filter(isAmazonOutboundLabelTransaction),
  );
  const returns = sumAmazonLabelGroup(
    labels.filter(isAmazonReturnLabelTransaction),
  );

  const feeStatus = releasedFees != null
    ? "released"
    : deferredFees != null
      ? "deferred"
      : null;

  return {
    amazonOrderId,
    releasedFees,
    releasedAdsFee,
    deferredFees: releasedFees != null ? null : deferredFees,
    deferredAdsFee: releasedFees != null ? null : deferredAdsFee,
    feeStatus,
    labelCost: outbound.cost,
    labelStatus: outbound.status,
    returnLabelCost: returns.cost,
    returnLabelStatus: returns.status,
    fba,
  };
}

function sumAmazonLabelGroup(labels: AmazonFinanceTransaction[]): {
  cost: number | null;
  status: "deferred" | "released" | null;
} {
  let signedTotal = 0;
  let sawLabel = false;
  let sawReleased = false;
  let sawDeferred = false;
  for (const label of labels) {
    const signed = labelSignedAmount(label);
    if (signed == null) continue;
    sawLabel = true;
    signedTotal += signed;
    if (isReleasedStatus(label.transactionStatus)) sawReleased = true;
    else if ((label.transactionStatus ?? "").trim().toUpperCase() === "DEFERRED") {
      sawDeferred = true;
    }
  }
  if (!sawLabel) return { cost: null, status: null };
  const cost = roundMoney(Math.max(0, -signedTotal));
  // A fully reversed outbound label is treated as no label.
  if (cost <= 0) return { cost: null, status: null };
  return {
    cost,
    status: sawReleased ? "released" : sawDeferred ? "deferred" : "released",
  };
}

export function applyAmazonFinancialsToOrder(
  order: AmazonOrderFinancialsRow,
  snapshot: AmazonOrderFinancialSnapshot | null,
  syncedAt: string,
): AppliedAmazonFinancials {
  if (
    !isAmazonFeesPostageInScope(
      order.createdAt,
      Boolean(order.ignoreAmazonFeesPostageCutoff),
    )
  ) {
    return { ...order, changed: false };
  }

  const next: AmazonOrderFinancialsRow = { ...order };

  if (snapshot?.feeStatus === "released" && snapshot.releasedFees != null) {
    next.amazonFeesActual = snapshot.releasedFees;
    next.amazonAdsFeeActual = snapshot.releasedAdsFee;
    next.amazonFeesSyncedAt = syncedAt;
    next.amazonFeesDeferred = null;
    next.amazonAdsFeeDeferred = null;
    next.amazonFeeStatus = "released";
    next.amazonFeesDeferredSyncedAt = null;
  } else if (snapshot?.feeStatus === "deferred" && snapshot.deferredFees != null) {
    if (order.amazonFeesActual != null) {
      next.amazonFeeStatus = "released";
    } else {
      next.amazonFeesActual = null;
      next.amazonAdsFeeActual = null;
      next.amazonFeesDeferred = snapshot.deferredFees;
      next.amazonAdsFeeDeferred = snapshot.deferredAdsFee;
      next.amazonFeeStatus = "deferred";
      next.amazonFeesDeferredSyncedAt = syncedAt;
    }
  } else if (order.amazonFeesActual != null) {
    next.amazonFeeStatus = "released";
  }

  if (snapshot?.fba) {
    next.amazonFba = true;
  }

  if (snapshot) {
    next.amazonLabelCost = snapshot.labelCost;
    next.amazonLabelStatus = snapshot.labelStatus;
    next.amazonReturnLabelCost = snapshot.returnLabelCost;
    next.amazonReturnLabelStatus = snapshot.returnLabelStatus;
    if (snapshot.labelCost != null || snapshot.returnLabelCost != null) {
      next.amazonLabelSyncedAt = syncedAt;
    }
  }

  const decided = decideAmazonPostage({
    tags: next.tags,
    shippingLabelCost: order.shippingLabelCost,
    shippingLabelGid: order.shippingLabelGid,
    amazonLabelCost: next.amazonLabelCost,
    amazonLabelStatus: next.amazonLabelStatus,
    amazonPostageSource: order.amazonPostageSource,
    amazonFba: next.amazonFba,
    fulfillmentStatus: order.fulfillmentStatus,
    cancelledAt: order.cancelledAt,
    financialStatus: order.financialStatus,
    trackingNumbers: order.trackingNumbers,
    shipmentStatus: order.shipmentStatus,
    createdAt: order.createdAt,
    ignoreAmazonFeesPostageCutoff: order.ignoreAmazonFeesPostageCutoff,
  });
  next.amazonPostageSource = decided.source;
  if (decided.source === "amazon_label_deferred") {
    const existing = order.shippingLabelCost;
    next.shippingLabelCost =
      existing != null &&
      (Math.abs(existing - AMAZON_OLD_STANDARD_POSTAGE) < 0.001 ||
        Math.abs(existing - AMAZON_OLD_DEFAULT_POSTAGE_EX_VAT) < 0.001)
        ? null
        : existing;
  } else {
    next.shippingLabelCost = decided.shippingLabelCost;
  }

  const computed = withComputedFinancials(rowToStoredOrder(next));
  next.cost = computed.cost;
  next.profit = computed.profit;

  const changed =
    next.amazonFeesActual !== order.amazonFeesActual ||
    next.amazonAdsFeeActual !== order.amazonAdsFeeActual ||
    next.amazonFeesDeferred !== order.amazonFeesDeferred ||
    next.amazonAdsFeeDeferred !== order.amazonAdsFeeDeferred ||
    next.amazonFeeStatus !== order.amazonFeeStatus ||
    next.amazonLabelCost !== order.amazonLabelCost ||
    next.amazonLabelStatus !== order.amazonLabelStatus ||
    next.amazonPostageSource !== order.amazonPostageSource ||
    next.amazonFba !== order.amazonFba ||
    next.amazonReturnLabelCost !== order.amazonReturnLabelCost ||
    next.amazonReturnLabelStatus !== order.amazonReturnLabelStatus ||
    next.shippingLabelCost !== order.shippingLabelCost ||
    next.cost !== order.cost ||
    next.profit !== order.profit;

  return { ...next, changed };
}

export function rowToStoredOrder(row: AmazonOrderFinancialsRow): StoredOrder {
  return {
    shopifyId: row.shopifyId,
    orderNumber: row.orderNumber,
    createdAt: row.createdAt,
    cancelledAt: row.cancelledAt,
    financialStatus: row.financialStatus,
    fulfillmentStatus: row.fulfillmentStatus,
    tags: row.tags,
    buyerName: null,
    ebayUsername: null,
    ebayOrderId: null,
    amazonOrderId: row.amazonOrderId,
    temuOrderId: null,
    amazonDeliverByAt: null,
    ebayDeliverByAt: null,
    shippingAddress: null,
    latitude: null,
    longitude: null,
    geocodeRegion: null,
    geocodedAt: null,
    currency: "GBP",
    revenue: row.revenue,
    refundAmount: row.refundAmount,
    refundedAt: null,
    subtotal: row.revenue,
    tax: 0,
    shippingCharged: 0,
    shippingLabelCost: row.shippingLabelCost,
    shippingLabelGid: row.shippingLabelGid,
    ebayFeeRate: null,
    ebayAdsFeeRate: null,
    ebayFeesActual: null,
    ebayAdsFeeActual: null,
    ebayFeesSyncedAt: null,
    amazonFeesActual: row.amazonFeesActual,
    amazonAdsFeeActual: row.amazonAdsFeeActual,
    amazonFeesSyncedAt: row.amazonFeesSyncedAt,
    amazonFeesDeferred: row.amazonFeesDeferred,
    amazonAdsFeeDeferred: row.amazonAdsFeeDeferred,
    amazonFeeStatus: row.amazonFeeStatus,
    amazonFeesDeferredSyncedAt: row.amazonFeesDeferredSyncedAt,
    amazonLabelCost: row.amazonLabelCost,
    amazonLabelStatus: row.amazonLabelStatus,
    amazonLabelSyncedAt: row.amazonLabelSyncedAt,
    amazonPostageSource: row.amazonPostageSource,
    amazonFba: row.amazonFba,
    amazonReturnLabelCost: row.amazonReturnLabelCost,
    amazonReturnLabelStatus: row.amazonReturnLabelStatus,
    ignoreAmazonFeesPostageCutoff: row.ignoreAmazonFeesPostageCutoff,
    temuFeesActual: null,
    temuAdjustmentActual: null,
    temuFeesSyncedAt: null,
    productCost: row.productCost,
    productCostManual: row.productCostManual,
    shippingService: null,
    shippingCarrier: null,
    trackingNumbers: row.trackingNumbers,
    trackingUrl: null,
    shipmentStatus: row.shipmentStatus,
    deliveredAt: null,
    itemCount: 0,
    cost: row.cost,
    profit: row.profit,
    platformFee: null,
    lineItems: [],
  };
}

export function amazonOrderNeedsFinancialsRefresh(
  order: Pick<
    AmazonOrderFinancialsRow,
    | "createdAt"
    | "amazonFeesActual"
    | "amazonFeesDeferred"
    | "amazonFeeStatus"
    | "amazonPostageSource"
    | "amazonLabelStatus"
  >,
  now = Date.now(),
): boolean {
  if (!isAmazonFeesPostageInScope(order.createdAt)) return false;
  if (order.amazonFeesActual == null) return true;
  if (order.amazonFeesDeferred != null || order.amazonFeeStatus === "deferred") {
    return true;
  }
  if (!order.amazonFeeStatus) return true;
  if (!order.amazonPostageSource) return true;
  if (
    order.amazonPostageSource === "none" ||
    order.amazonPostageSource === "flat_2_69"
  ) {
    return true;
  }
  if (order.amazonLabelStatus === "deferred") return true;
  const created = Date.parse(order.createdAt);
  if (Number.isFinite(created) && now - created <= RECENT_ORDER_DAYS * 86400000) {
    return true;
  }
  return false;
}

export function amazonFinancialsLastCheckedAt(
  order: Pick<
    AmazonOrderFinancialsRow,
    "amazonFeesSyncedAt" | "amazonFeesDeferredSyncedAt" | "amazonLabelSyncedAt"
  >,
): number {
  const stamps = [
    order.amazonFeesSyncedAt,
    order.amazonFeesDeferredSyncedAt,
    order.amazonLabelSyncedAt,
  ]
    .map((value) => (value ? Date.parse(value) : Number.NaN))
    .filter((value) => Number.isFinite(value));
  return stamps.length ? Math.max(...stamps) : 0;
}

export function amazonFinancialsPriority(
  order: Pick<
    AmazonOrderFinancialsRow,
    | "createdAt"
    | "amazonFeesActual"
    | "amazonFeesDeferred"
    | "amazonFeeStatus"
    | "amazonLabelStatus"
  >,
  now = Date.now(),
): number {
  if (order.amazonFeesActual == null && order.amazonFeesDeferred == null) {
    return 0;
  }
  if (
    order.amazonFeesDeferred != null ||
    order.amazonFeeStatus === "deferred" ||
    order.amazonLabelStatus === "deferred"
  ) {
    return 1;
  }
  if (!order.amazonFeeStatus) return 2;
  const created = Date.parse(order.createdAt);
  if (Number.isFinite(created) && now - created <= RECENT_ORDER_DAYS * 86400000) {
    return 3;
  }
  return 4;
}

export function amazonFinancialsCooldownMs(
  order: Pick<
    AmazonOrderFinancialsRow,
    | "createdAt"
    | "amazonFeesActual"
    | "amazonFeesDeferred"
    | "amazonFeeStatus"
    | "amazonLabelStatus"
  >,
  now = Date.now(),
): number {
  if (order.amazonFeesActual == null && order.amazonFeesDeferred == null) {
    return AMAZON_FINANCIALS_NO_FEE_COOLDOWN_MS;
  }
  if (
    order.amazonFeesDeferred != null ||
    order.amazonFeeStatus === "deferred" ||
    order.amazonLabelStatus === "deferred"
  ) {
    return AMAZON_FINANCIALS_DEFERRED_OR_RECENT_COOLDOWN_MS;
  }
  const created = Date.parse(order.createdAt);
  if (Number.isFinite(created) && now - created <= RECENT_ORDER_DAYS * 86400000) {
    return AMAZON_FINANCIALS_DEFERRED_OR_RECENT_COOLDOWN_MS;
  }
  return AMAZON_FINANCIALS_SETTLED_COOLDOWN_MS;
}

export function amazonFinancialsIsCoolingDown(
  order: Pick<
    AmazonOrderFinancialsRow,
    | "createdAt"
    | "amazonFeesActual"
    | "amazonFeesDeferred"
    | "amazonFeeStatus"
    | "amazonLabelStatus"
    | "amazonFeesSyncedAt"
    | "amazonFeesDeferredSyncedAt"
    | "amazonLabelSyncedAt"
  >,
  now = Date.now(),
): boolean {
  const lastChecked = amazonFinancialsLastCheckedAt(order);
  if (lastChecked <= 0) return false;
  return now - lastChecked < amazonFinancialsCooldownMs(order, now);
}

export function rankAmazonFinancialsCandidates(
  orders: AmazonOrderFinancialsRow[],
  now = Date.now(),
): AmazonOrderFinancialsRow[] {
  return [...orders]
    .filter(
      (order) =>
        isAmazonFeesPostageInScope(order.createdAt) &&
        Boolean(order.amazonOrderId?.trim()) &&
        !amazonFinancialsIsCoolingDown(order, now),
    )
    .sort((left, right) => {
      const leftNeverChecked = amazonFinancialsLastCheckedAt(left) <= 0 ? 0 : 1;
      const rightNeverChecked = amazonFinancialsLastCheckedAt(right) <= 0 ? 0 : 1;
      const priority =
        amazonFinancialsPriority(left, now) - amazonFinancialsPriority(right, now);
      if (priority !== 0) return priority;
      if (leftNeverChecked !== rightNeverChecked) {
        return leftNeverChecked - rightNeverChecked;
      }
      const checked =
        amazonFinancialsLastCheckedAt(left) - amazonFinancialsLastCheckedAt(right);
      if (checked !== 0) return checked;
      return right.createdAt.localeCompare(left.createdAt);
    });
}

async function listTransactionsWindow(
  marketplaceId: string,
  postedAfter: Date,
  postedBefore: Date,
  deadline: number,
): Promise<AmazonFinanceTransaction[]> {
  const collected: AmazonFinanceTransaction[] = [];
  let nextToken: string | undefined;

  for (let page = 0; page < 80; page += 1) {
    if (Date.now() >= deadline) break;
    if (page > 0 || collected.length > 0) await wait(AMAZON_FINANCIALS_DELAY_MS);
    let data: TransactionsResponse;
    try {
      data = await amazonFetch<TransactionsResponse>({
        path: "/finances/2024-06-19/transactions",
        query: {
          marketplaceId,
          postedAfter: postedAfter.toISOString(),
          postedBefore: postedBefore.toISOString(),
          nextToken,
        },
      });
    } catch (error) {
      if (!(error instanceof AmazonApiError) || error.status !== 429) {
        throw error;
      }
      await wait(4000);
      data = await amazonFetch<TransactionsResponse>({
        path: "/finances/2024-06-19/transactions",
        query: {
          marketplaceId,
          postedAfter: postedAfter.toISOString(),
          postedBefore: postedBefore.toISOString(),
          nextToken,
        },
      });
    }
    collected.push(...(data.payload?.transactions ?? data.transactions ?? []));
    nextToken = data.payload?.nextToken ?? data.nextToken;
    if (!nextToken) break;
  }

  return collected;
}

export async function listAmazonFinanceTransactions(options: {
  postedAfter: Date;
  postedBefore: Date;
  deadline?: number;
}): Promise<AmazonFinanceTransaction[]> {
  const { marketplaceId } = getAmazonConfig();
  const deadline = options.deadline ?? Number.POSITIVE_INFINITY;
  const collected: AmazonFinanceTransaction[] = [];
  const windowMs = WINDOW_DAYS * 24 * 60 * 60 * 1000;

  for (
    let windowStart = new Date(options.postedAfter);
    windowStart < options.postedBefore;
    windowStart = new Date(windowStart.getTime() + windowMs)
  ) {
    if (Date.now() >= deadline) break;
    const windowEnd = new Date(
      Math.min(options.postedBefore.getTime(), windowStart.getTime() + windowMs),
    );
    if (collected.length > 0) await wait(AMAZON_FINANCIALS_DELAY_MS);
    const rows = await listTransactionsWindow(
      marketplaceId,
      windowStart,
      windowEnd,
      deadline,
    );
    collected.push(...rows);
  }

  return collected;
}

export type AmazonOrderTransactionsFetch = {
  complete: boolean;
  transactions: AmazonFinanceTransaction[];
};

export async function fetchAmazonOrderFinanceTransactions(
  amazonOrderId: string,
  deadline: number,
  options?: {
    delayMs?: number;
    waitFn?: (ms: number) => Promise<void>;
    now?: () => number;
  },
): Promise<AmazonOrderTransactionsFetch> {
  const { marketplaceId } = getAmazonConfig();
  const delayMs = options?.delayMs ?? AMAZON_FINANCIALS_DELAY_MS;
  const waitFn = options?.waitFn ?? wait;
  const now = options?.now ?? Date.now;
  const collected: AmazonFinanceTransaction[] = [];
  let nextToken: string | undefined;

  for (let page = 0; page < ORDER_TRANSACTION_PAGE_LIMIT; page += 1) {
    if (now() >= deadline) {
      return { complete: false, transactions: collected };
    }
    if (page > 0) await waitFn(delayMs);
    if (now() >= deadline) {
      return { complete: false, transactions: collected };
    }
    let data: TransactionsResponse;
    try {
      data = await amazonFetch<TransactionsResponse>({
        path: "/finances/2024-06-19/transactions",
        query: {
          marketplaceId,
          relatedIdentifierName: "ORDER_ID",
          relatedIdentifierValue: amazonOrderId,
          nextToken,
        },
      });
    } catch (error) {
      if (!(error instanceof AmazonApiError) || error.status !== 429) {
        throw error;
      }
      await waitFn(4000);
      if (now() >= deadline) {
        return { complete: false, transactions: collected };
      }
      data = await amazonFetch<TransactionsResponse>({
        path: "/finances/2024-06-19/transactions",
        query: {
          marketplaceId,
          relatedIdentifierName: "ORDER_ID",
          relatedIdentifierValue: amazonOrderId,
          nextToken,
        },
      });
    }
    collected.push(...(data.payload?.transactions ?? data.transactions ?? []));
    nextToken = data.payload?.nextToken ?? data.nextToken;
    if (!nextToken) {
      return { complete: true, transactions: collected };
    }
  }

  return { complete: false, transactions: collected };
}

function asMoney(value: unknown): number | null {
  if (value == null || value === "") return null;
  const amount = Number(value);
  return Number.isFinite(amount) ? amount : null;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => String(item ?? "").trim())
    .filter((item) => item.length > 0);
}

function asStatus(
  value: unknown,
): "deferred" | "released" | null {
  return value === "deferred" || value === "released" ? value : null;
}

function asPostageSource(
  value: unknown,
): StoredOrder["amazonPostageSource"] {
  if (
    value === "amazon_label" ||
    value === "amazon_label_deferred" ||
    value === "flat_2_69" ||
    value === "shopify_label" ||
    value === "manual" ||
    value === "fba" ||
    value === "none"
  ) {
    return value;
  }
  return null;
}

export function amazonFinancialsRowFromUnknown(
  row: Record<string, unknown>,
): AmazonOrderFinancialsRow {
  return {
    shopifyId: Number(row.shopify_id),
    orderNumber: String(row.order_number ?? ""),
    createdAt: String(row.created_at ?? ""),
    tags: (row.tags as string | null) ?? null,
    amazonOrderId: (row.amazon_order_id as string | null) ?? null,
    revenue: Number(row.revenue ?? 0),
    refundAmount: Number(row.refund_amount ?? 0),
    productCost: asMoney(row.product_cost),
    productCostManual: Boolean(row.product_cost_manual),
    shippingLabelCost: asMoney(row.shipping_label_cost),
    shippingLabelGid: (row.shipping_label_gid as string | null) ?? null,
    cancelledAt: (row.cancelled_at as string | null) ?? null,
    financialStatus: String(row.financial_status ?? "paid"),
    fulfillmentStatus: (row.fulfillment_status as string | null) ?? null,
    trackingNumbers: asStringArray(row.tracking_numbers),
    shipmentStatus: (row.shipment_status as string | null) ?? null,
    amazonFeesActual: asMoney(row.amazon_fees_actual),
    amazonAdsFeeActual: asMoney(row.amazon_ads_fee_actual),
    amazonFeesSyncedAt: (row.amazon_fees_synced_at as string | null) ?? null,
    amazonFeesDeferred: asMoney(row.amazon_fees_deferred),
    amazonAdsFeeDeferred: asMoney(row.amazon_ads_fee_deferred),
    amazonFeeStatus: asStatus(row.amazon_fee_status),
    amazonFeesDeferredSyncedAt:
      (row.amazon_fees_deferred_synced_at as string | null) ?? null,
    amazonLabelCost: asMoney(row.amazon_label_cost),
    amazonLabelStatus: asStatus(row.amazon_label_status),
    amazonLabelSyncedAt: (row.amazon_label_synced_at as string | null) ?? null,
    amazonPostageSource: asPostageSource(row.amazon_postage_source),
    amazonFba: typeof row.amazon_fba === "boolean" ? row.amazon_fba : null,
    amazonReturnLabelCost: asMoney(row.amazon_return_label_cost),
    amazonReturnLabelStatus: asStatus(row.amazon_return_label_status),
    cost: asMoney(row.cost),
    profit: asMoney(row.profit),
  };
}

async function recordAmazonFinancialsError(
  error: string,
  order?: Pick<AmazonOrderFinancialsRow, "orderNumber" | "amazonOrderId">,
): Promise<void> {
  console.error("[amazon-financials]", error);
  try {
    await recordPipelineFailure({
      channel: "amazon",
      orderNumber: order?.orderNumber ?? null,
      marketplaceOrderId: order?.amazonOrderId ?? null,
      docNumber: null,
      error,
      attempts: 1,
      ukTime: new Date().toLocaleString("en-GB", { timeZone: "Europe/London" }),
      notified: false,
    });
  } catch (recordError) {
    console.error(
      "[amazon-financials] could not record pipeline failure:",
      recordError instanceof Error ? recordError.message : recordError,
    );
  }
}

export async function loadAmazonOrdersForFinancials(): Promise<
  AmazonOrderFinancialsRow[]
> {
  const supabase = createSupabaseAdmin();
  const rows: AmazonOrderFinancialsRow[] = [];
  const pageSize = 1000;

  for (let from = 0; from < 50000; from += pageSize) {
    const { data, error } = await supabase
      .from("orders")
      .select("*")
      .gte("created_at", AMAZON_FEES_POSTAGE_CUTOFF)
      .order("created_at", { ascending: false })
      .range(from, from + pageSize - 1);
    if (error) throw new Error(error.message);
    const page = (data ?? []) as Record<string, unknown>[];
    for (const row of page) {
      const mapped = amazonFinancialsRowFromUnknown(row);
      const amazonTagged = getSalesChannel(mapped.tags) === "Amazon";
      if (!amazonTagged && !mapped.amazonOrderId?.trim()) continue;
      if (!isAmazonFeesPostageInScope(mapped.createdAt)) continue;
      rows.push(mapped);
    }
    if (page.length < pageSize) break;
  }

  return rows;
}

export async function persistAmazonOrderFinancials(
  row: AppliedAmazonFinancials,
): Promise<void> {
  if (!isAmazonFeesPostageInScope(row.createdAt)) return;
  const supabase = createSupabaseAdmin();
  const { error } = await supabase
    .from("orders")
    .update({
      amazon_fees_actual: row.amazonFeesActual,
      amazon_ads_fee_actual: row.amazonAdsFeeActual,
      amazon_fees_synced_at: row.amazonFeesSyncedAt,
      amazon_fees_deferred: row.amazonFeesDeferred,
      amazon_ads_fee_deferred: row.amazonAdsFeeDeferred,
      amazon_fee_status: row.amazonFeeStatus,
      amazon_fees_deferred_synced_at: row.amazonFeesDeferredSyncedAt,
      amazon_label_cost: row.amazonLabelCost,
      amazon_label_status: row.amazonLabelStatus,
      amazon_label_synced_at: row.amazonLabelSyncedAt,
      amazon_postage_source: row.amazonPostageSource,
      amazon_fba: row.amazonFba,
      amazon_return_label_cost: row.amazonReturnLabelCost,
      amazon_return_label_status: row.amazonReturnLabelStatus,
      shipping_label_cost: row.shippingLabelCost,
      cost: row.cost,
      profit: row.profit,
    } as never)
    .eq("shopify_id", row.shopifyId)
    .gte("created_at", AMAZON_FEES_POSTAGE_CUTOFF);
  if (error) throw new Error(error.message);
}

export async function persistAmazonOrderFinancialsTimestamps(
  row: Pick<
    AppliedAmazonFinancials,
    | "shopifyId"
    | "createdAt"
    | "amazonFeesSyncedAt"
    | "amazonFeesDeferredSyncedAt"
    | "amazonLabelSyncedAt"
  >,
): Promise<void> {
  if (!isAmazonFeesPostageInScope(row.createdAt)) return;
  const supabase = createSupabaseAdmin();
  const { error } = await supabase
    .from("orders")
    .update({
      amazon_fees_synced_at: row.amazonFeesSyncedAt,
      amazon_fees_deferred_synced_at: row.amazonFeesDeferredSyncedAt,
      amazon_label_synced_at: row.amazonLabelSyncedAt,
    } as never)
    .eq("shopify_id", row.shopifyId)
    .gte("created_at", AMAZON_FEES_POSTAGE_CUTOFF);
  if (error) throw new Error(error.message);
}

function stampCheckedAmazonOrder(
  order: AmazonOrderFinancialsRow,
  syncedAt: string,
): AmazonOrderFinancialsRow {
  return {
    ...order,
    amazonFeesSyncedAt: syncedAt,
    amazonFeesDeferredSyncedAt: syncedAt,
    amazonLabelSyncedAt: syncedAt,
  };
}

export type AmazonFinancialsSyncDeps = {
  loadOrders?: () => Promise<AmazonOrderFinancialsRow[]>;
  fetchOrderTransactions?: (
    amazonOrderId: string,
    deadline: number,
  ) => Promise<AmazonOrderTransactionsFetch>;
  persist?: (row: AppliedAmazonFinancials) => Promise<void>;
  persistTimestamps?: (
    row: Pick<
      AppliedAmazonFinancials,
      | "shopifyId"
      | "createdAt"
      | "amazonFeesSyncedAt"
      | "amazonFeesDeferredSyncedAt"
      | "amazonLabelSyncedAt"
    >,
  ) => Promise<void>;
  now?: () => number;
  waitFn?: (ms: number) => Promise<void>;
  delayMs?: number;
  configured?: boolean;
};

export async function syncAmazonOrderFinancials(options?: {
  timeBudgetMs?: number;
  persist?: boolean;
  deps?: AmazonFinancialsSyncDeps;
}): Promise<{
  candidates: number;
  checked: number;
  saved: number;
  updated: number;
  skipped: number;
  stoppedEarly: boolean;
  errors: string[];
}> {
  const persistEnabled = options?.persist !== false;
  const timeBudgetMs = options?.timeBudgetMs ?? AMAZON_FINANCIALS_TIME_BUDGET_MS;
  const now = options?.deps?.now ?? Date.now;
  const waitFn = options?.deps?.waitFn ?? wait;
  const delayMs = options?.deps?.delayMs ?? AMAZON_FINANCIALS_DELAY_MS;
  const started = now();
  const deadline = started + timeBudgetMs;
  const fetchDeadline = deadline - AMAZON_FINANCIALS_SAVE_RESERVE_MS;
  const usingTestDeps = Boolean(options?.deps?.loadOrders);
  const errors: string[] = [];
  const empty = {
    candidates: 0,
    checked: 0,
    saved: 0,
    updated: 0,
    skipped: 0,
    stoppedEarly: false,
    errors,
  };

  const configured = options?.deps?.configured ?? isSupabaseConfigured();
  if (!configured && !options?.deps?.loadOrders) {
    return {
      ...empty,
      errors: ["Supabase is not configured."],
    };
  }

  const orders = await (options?.deps?.loadOrders ?? loadAmazonOrdersForFinancials)();
  const candidates = rankAmazonFinancialsCandidates(orders, started);
  if (candidates.length === 0) {
    return {
      ...empty,
      skipped: orders.length,
    };
  }

  const syncedAt = new Date(started).toISOString();
  let checked = 0;
  let saved = 0;
  let updated = 0;
  let stoppedEarly = false;
  let firstFetch = true;

  for (const order of candidates) {
    if (now() >= fetchDeadline) {
      stoppedEarly = true;
      break;
    }
    if (!isAmazonFeesPostageInScope(order.createdAt)) {
      continue;
    }
    const amazonOrderId = order.amazonOrderId?.trim();
    if (!amazonOrderId) {
      continue;
    }

    try {
      if (!firstFetch) {
        await waitFn(delayMs);
      }
      firstFetch = false;
      if (now() >= fetchDeadline) {
        stoppedEarly = true;
        break;
      }

      const fetched = await (
        options?.deps?.fetchOrderTransactions ??
        ((id: string, until: number) =>
          fetchAmazonOrderFinanceTransactions(id, until, {
            now,
            waitFn,
            delayMs,
          }))
      )(amazonOrderId, fetchDeadline);

      if (!fetched.complete) {
        if (now() >= fetchDeadline) {
          stoppedEarly = true;
          break;
        }
        continue;
      }

      checked += 1;
      const stampedBase = stampCheckedAmazonOrder(order, syncedAt);

      if (fetched.transactions.length === 0) {
        if (persistEnabled) {
          await (
            options?.deps?.persistTimestamps ?? persistAmazonOrderFinancialsTimestamps
          )(stampedBase);
        }
        saved += 1;
        continue;
      }

      const snapshot = snapshotAmazonOrderFinancials(
        amazonOrderId,
        fetched.transactions,
      );
      const applied = applyAmazonFinancialsToOrder(order, snapshot, syncedAt);
      const next: AppliedAmazonFinancials = {
        ...applied,
        amazonFeesSyncedAt: syncedAt,
        amazonFeesDeferredSyncedAt: syncedAt,
        amazonLabelSyncedAt: syncedAt,
        changed: true,
      };

      if (applied.changed) {
        if (persistEnabled) {
          await (options?.deps?.persist ?? persistAmazonOrderFinancials)(next);
        }
        updated += 1;
        saved += 1;
      } else {
        if (persistEnabled) {
          await (
            options?.deps?.persistTimestamps ?? persistAmazonOrderFinancialsTimestamps
          )(next);
        }
        saved += 1;
      }
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : `Amazon financials update failed for ${order.orderNumber}`;
      errors.push(message);
      if (!usingTestDeps) {
        await recordAmazonFinancialsError(message, order);
      }
    }
  }

  return {
    candidates: candidates.length,
    checked,
    saved,
    updated,
    skipped: orders.length - checked,
    stoppedEarly: stoppedEarly || now() >= deadline,
    errors,
  };
}
