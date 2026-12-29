import {
  AMAZON_FEES_POSTAGE_CUTOFF,
  isAmazonFeesPostageInScope,
} from "@/lib/orders/amazon-fees-postage-cutoff";
import { getSalesChannel } from "@/lib/orders/channel";
import { isOrderCancelled } from "@/lib/orders/order-status";
import { AMAZON_FEE_RATE } from "@/lib/orders/platform-fees";
import type { StoredOrder } from "@/lib/orders/types";

export { AMAZON_FEES_POSTAGE_CUTOFF, isAmazonFeesPostageInScope };

export type AmazonFeeStatus = "deferred" | "released";
export type AmazonLabelStatus = "deferred" | "released";
export type AmazonPostageSource =
  | "amazon_label"
  | "amazon_label_deferred"
  | "flat_2_69"
  | "shopify_label"
  | "manual"
  | "fba"
  | "none";

/** Old catalog/standard Amazon postage. Not treated as a known cost. */
export const AMAZON_OLD_STANDARD_POSTAGE = 2.58;
/** Saved £2.24 is the old default without VAT. Not treated as a known cost. */
export const AMAZON_OLD_DEFAULT_POSTAGE_EX_VAT = 2.24;
/** Flat VAT-inclusive postage when dispatched with no Amazon label. */
export const AMAZON_FLAT_POSTAGE = 2.69;

export type AmazonProfitInput = {
  tags?: string | null;
  createdAt?: string | null;
  revenue?: number | null;
  amazonFeesActual?: number | null;
  shippingLabelCost?: number | null;
  shippingLabelGid?: string | null;
  amazonFeesDeferred?: number | null;
  amazonFeeStatus?: AmazonFeeStatus | null;
  amazonLabelCost?: number | null;
  amazonLabelStatus?: AmazonLabelStatus | null;
  amazonPostageSource?: AmazonPostageSource | null;
  amazonFba?: boolean | null;
  amazonReturnLabelCost?: number | null;
  fulfillmentStatus?: string | null;
  cancelledAt?: string | null;
  financialStatus?: string | null;
  trackingNumbers?: string[] | null;
  shipmentStatus?: string | null;
  /** Dry-run only: apply the new rules even when created_at is before the cutoff. */
  ignoreAmazonFeesPostageCutoff?: boolean;
};

function amazonOrderUsesNewFeesPostage(order: AmazonProfitInput): boolean {
  return isAmazonFeesPostageInScope(
    order.createdAt,
    Boolean(order.ignoreAmazonFeesPostageCutoff),
  );
}

function finiteFee(value: number | null | undefined): number | null {
  if (value == null || !Number.isFinite(value) || value < 0) return null;
  return value;
}

function moneyEquals(value: number | null | undefined, expected: number): boolean {
  return value != null && Math.abs(value - expected) < 0.001;
}

export function isAmazonProfitOrder(
  order: Pick<StoredOrder, "tags"> | { tags?: string | null },
): boolean {
  return getSalesChannel(order.tags) === "Amazon";
}

/**
 * In-scope: released Amazon fee, else deferred. Never both. Never the 18.5% estimate.
 * Before the cutoff: saved amazon_fees_actual, otherwise revenue x 18.5%.
 */
export function resolveAmazonTrackerFee(
  order: AmazonProfitInput,
): { fee: number | null; status: AmazonFeeStatus | "none" | "estimate" } {
  if (!amazonOrderUsesNewFeesPostage(order)) {
    const saved = finiteFee(order.amazonFeesActual);
    if (saved != null) {
      return { fee: saved, status: "released" };
    }
    const revenue = order.revenue;
    if (revenue != null && Number.isFinite(revenue)) {
      return { fee: revenue * AMAZON_FEE_RATE, status: "estimate" };
    }
    return { fee: null, status: "none" };
  }
  const released = finiteFee(order.amazonFeesActual);
  if (released != null) {
    return { fee: released, status: "released" };
  }
  const deferred = finiteFee(order.amazonFeesDeferred);
  if (deferred != null) {
    return { fee: deferred, status: "deferred" };
  }
  return { fee: null, status: "none" };
}

export function isAmazonOrderDispatched(order: AmazonProfitInput): boolean {
  const fulfillment = order.fulfillmentStatus?.trim().toLowerCase() ?? "";
  if (fulfillment === "fulfilled" || fulfillment === "partial") return true;
  if ((order.trackingNumbers ?? []).some((value) => value.trim())) return true;
  if (order.shipmentStatus?.trim()) return true;
  return false;
}

export function isKeptAmazonPostageAmount(
  amount: number | null | undefined,
): boolean {
  if (amount == null || !Number.isFinite(amount) || amount <= 0) return false;
  if (moneyEquals(amount, AMAZON_OLD_STANDARD_POSTAGE)) return false;
  if (moneyEquals(amount, AMAZON_OLD_DEFAULT_POSTAGE_EX_VAT)) return false;
  if (moneyEquals(amount, AMAZON_FLAT_POSTAGE)) return false;
  return true;
}

export function decideAmazonPostage(order: AmazonProfitInput): {
  postage: number | null;
  source: AmazonPostageSource;
  shippingLabelCost: number | null;
} {
  if (!amazonOrderUsesNewFeesPostage(order)) {
    return {
      postage: order.shippingLabelCost ?? null,
      source: "manual",
      shippingLabelCost: order.shippingLabelCost ?? null,
    };
  }
  if (
    order.amazonLabelStatus === "released" &&
    order.amazonLabelCost != null &&
    order.amazonLabelCost > 0
  ) {
    return {
      postage: order.amazonLabelCost,
      source: "amazon_label",
      shippingLabelCost: order.amazonLabelCost,
    };
  }
  if (
    order.amazonLabelStatus === "deferred" &&
    order.amazonLabelCost != null &&
    order.amazonLabelCost > 0
  ) {
    return {
      postage: order.amazonLabelCost,
      source: "amazon_label_deferred",
      shippingLabelCost: order.shippingLabelCost ?? null,
    };
  }
  if (order.shippingLabelGid?.trim()) {
    return {
      postage: order.shippingLabelCost ?? null,
      source: "shopify_label",
      shippingLabelCost: order.shippingLabelCost ?? null,
    };
  }
  const keptManual =
    isKeptAmazonPostageAmount(order.shippingLabelCost) &&
    (order.amazonPostageSource === "manual" ||
      order.amazonPostageSource == null ||
      order.amazonPostageSource === "shopify_label");
  if (keptManual) {
    return {
      postage: order.shippingLabelCost ?? null,
      source: "manual",
      shippingLabelCost: order.shippingLabelCost ?? null,
    };
  }
  if (order.amazonFba) {
    return { postage: 0, source: "fba", shippingLabelCost: 0 };
  }
  const cancelled = isOrderCancelled({
    financialStatus: order.financialStatus ?? "",
    cancelledAt: order.cancelledAt,
  });
  const dispatched = isAmazonOrderDispatched(order);
  if (!dispatched || (cancelled && !dispatched)) {
    return { postage: null, source: "none", shippingLabelCost: null };
  }
  return {
    postage: AMAZON_FLAT_POSTAGE,
    source: "flat_2_69",
    shippingLabelCost: AMAZON_FLAT_POSTAGE,
  };
}

/**
 * Tracker postage for Amazon after the postage rule is applied.
 * The old standard £2.58 is never treated as known postage.
 */
export function resolveAmazonTrackerPostage(order: AmazonProfitInput): {
  postage: number | null;
  source: AmazonPostageSource;
} {
  const decided = decideAmazonPostage(order);
  return { postage: decided.postage, source: decided.source };
}

export function readAmazonFinancialFields(row: object): Pick<
  StoredOrder,
  | "amazonFeesDeferred"
  | "amazonAdsFeeDeferred"
  | "amazonFeeStatus"
  | "amazonFeesDeferredSyncedAt"
  | "amazonLabelCost"
  | "amazonLabelStatus"
  | "amazonLabelSyncedAt"
  | "amazonPostageSource"
  | "amazonFba"
  | "amazonReturnLabelCost"
  | "amazonReturnLabelStatus"
> {
  const fields = row as Record<string, unknown>;
  const money = (value: unknown) => {
    if (value == null || value === "") return null;
    const amount = Number(value);
    return Number.isFinite(amount) ? amount : null;
  };
  const feeStatus =
    fields.amazon_fee_status === "deferred" ||
    fields.amazon_fee_status === "released"
      ? fields.amazon_fee_status
      : null;
  const labelStatus =
    fields.amazon_label_status === "deferred" ||
    fields.amazon_label_status === "released"
      ? fields.amazon_label_status
      : null;
  const returnLabelStatus =
    fields.amazon_return_label_status === "deferred" ||
    fields.amazon_return_label_status === "released"
      ? fields.amazon_return_label_status
      : null;
  const postageSource =
    fields.amazon_postage_source === "amazon_label" ||
    fields.amazon_postage_source === "amazon_label_deferred" ||
    fields.amazon_postage_source === "flat_2_69" ||
    fields.amazon_postage_source === "shopify_label" ||
    fields.amazon_postage_source === "manual" ||
    fields.amazon_postage_source === "fba" ||
    fields.amazon_postage_source === "none"
      ? fields.amazon_postage_source
      : null;

  return {
    amazonFeesDeferred: money(fields.amazon_fees_deferred),
    amazonAdsFeeDeferred: money(fields.amazon_ads_fee_deferred),
    amazonFeeStatus: feeStatus,
    amazonFeesDeferredSyncedAt:
      (fields.amazon_fees_deferred_synced_at as string | null) ?? null,
    amazonLabelCost: money(fields.amazon_label_cost),
    amazonLabelStatus: labelStatus,
    amazonLabelSyncedAt: (fields.amazon_label_synced_at as string | null) ?? null,
    amazonPostageSource: postageSource,
    amazonFba:
      typeof fields.amazon_fba === "boolean" ? fields.amazon_fba : null,
    amazonReturnLabelCost: money(fields.amazon_return_label_cost),
    amazonReturnLabelStatus: returnLabelStatus,
  };
}

export function amazonReturnPostage(
  order: Pick<
    AmazonProfitInput,
    "amazonReturnLabelCost" | "createdAt" | "ignoreAmazonFeesPostageCutoff"
  >,
): number {
  if (
    !isAmazonFeesPostageInScope(
      order.createdAt,
      Boolean(order.ignoreAmazonFeesPostageCutoff),
    )
  ) {
    return 0;
  }
  const amount = order.amazonReturnLabelCost;
  if (amount == null || !Number.isFinite(amount) || amount <= 0) return 0;
  return amount;
}

export function amazonPostageSourceLabel(
  source: AmazonPostageSource | null | undefined,
): string | null {
  switch (source) {
    case "amazon_label":
      return "Amazon label";
    case "amazon_label_deferred":
      return "Amazon label (pending release)";
    case "flat_2_69":
      return "flat £2.69 including VAT";
    case "shopify_label":
      return "Shopify label";
    case "manual":
      return "manual postage";
    case "fba":
      return "FBA (fulfilment fee is in Amazon fees)";
    case "none":
      return "no postage recorded";
    default:
      return null;
  }
}
