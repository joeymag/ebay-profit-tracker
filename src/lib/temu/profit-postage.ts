import { getSalesChannel } from "@/lib/orders/channel";
import { PRODUCT_COST_VAT_RATE } from "@/lib/orders/product-cost-vat";
import { TEMU_THIRD_PARTY_LABEL_GROSS } from "@/lib/quickbooks/order-mapper";
import { roundMoney } from "@/lib/quickbooks/money";
import { postageGrossFromSignedLabelTotals } from "@/lib/temu/label-postage";
import { temuManualPostageOverride } from "@/lib/temu/manual-postage-overrides";

/** 27 June 2026 00:00 UK time (BST, UTC+1). */
export const TEMU_PROFIT_CUTOFF_ISO = "2026-06-26T23:00:00.000Z";

export const TEMU_KNOWN_VAT_INCLUSIVE_THIRD_PARTY = TEMU_THIRD_PARTY_LABEL_GROSS;
export const TEMU_KNOWN_VAT_INCLUSIVE_3073 = 2.71;
export const TEMU_KNOWN_VAT_INCLUSIVE_2127 = 2.58;

export type TemuProfitPostageSource =
  | "temu_label"
  | "third_party_flat"
  | "temu_label_off_balance"
  | "stored_plus_vat"
  | "stored_already_inclusive"
  | "stored_unclassified"
  | "legacy";

export type TemuProfitPostageInput = {
  createdAt?: string | null;
  orderNumber?: string | null;
  tags?: string | null;
  temuOrderId?: string | null;
  temuSettledAt?: string | null;
  temuSettlementPaymentExists?: boolean | null;
  shippingLabelCost?: number | null;
  temuLabelSignedTotals?: number[] | null;
};

export type TemuProfitPostageResult = {
  postageGross: number | null;
  source: TemuProfitPostageSource | null;
  reason: string;
  hasLabelRefund: boolean;
  unclassified: boolean;
};

export function isTemuProfitFixOrder(input: {
  createdAt?: string | null;
  tags?: string | null;
}): boolean {
  if (getSalesChannel(input.tags) !== "Temu") return false;
  const createdAt = input.createdAt?.trim() ?? "";
  if (!createdAt) return true;
  return createdAt >= TEMU_PROFIT_CUTOFF_ISO;
}

export function isTemuOrderSettled(input: {
  temuSettledAt?: string | null;
  temuSettlementPaymentExists?: boolean | null;
}): boolean {
  return Boolean(input.temuSettledAt?.trim()) || Boolean(input.temuSettlementPaymentExists);
}

function moneyEquals(left: number, right: number): boolean {
  return Math.abs(roundMoney(left) - roundMoney(right)) < 0.001;
}

function labelPostageFromSignedTotals(
  signedTotals: number[] | null | undefined,
): { postageGross: number; hasLabelRefund: boolean } | null {
  if (!signedTotals?.length) return null;
  return postageGrossFromSignedLabelTotals(signedTotals);
}

/**
 * Settled postage follows the QuickBooks decision in order-reader.ts:
 * CSV-linked Temu label, then the manual override, then the £2.69 third-party
 * flat. Cancelled orders keep postage unless the Temu label itself was refunded.
 */
export function resolveSettledTemuPostage(
  input: TemuProfitPostageInput,
): TemuProfitPostageResult {
  const labelPostage = labelPostageFromSignedTotals(input.temuLabelSignedTotals);
  if (labelPostage) {
    return {
      postageGross: labelPostage.postageGross,
      source: "temu_label",
      reason:
        "Settled Temu label charge from Shipping label purchase and adjustment rows, sign reversed so the VAT-inclusive cost is positive.",
      hasLabelRefund: labelPostage.hasLabelRefund,
      unclassified: false,
    };
  }

  const override = temuManualPostageOverride(input.temuOrderId);
  if (override) {
    return {
      postageGross: override.postageGross,
      source: "temu_label_off_balance",
      reason: override.reason,
      hasLabelRefund: false,
      unclassified: false,
    };
  }

  if (isTemuOrderSettled(input)) {
    return {
      postageGross: TEMU_THIRD_PARTY_LABEL_GROSS,
      source: "third_party_flat",
      reason:
        "Settled order has no Temu label charge, so postage is the third-party flat £2.69 including VAT.",
      hasLabelRefund: false,
      unclassified: false,
    };
  }

  return {
    postageGross: null,
    source: null,
    reason: "Settled postage could not be resolved.",
    hasLabelRefund: false,
    unclassified: false,
  };
}

function classifyUnsettledStoredPostage(
  input: TemuProfitPostageInput,
): TemuProfitPostageResult {
  const stored = input.shippingLabelCost;
  if (stored == null) {
    return {
      postageGross: null,
      source: null,
      reason: "Stored shipping_label_cost is missing, so cost and profit stay blank.",
      hasLabelRefund: false,
      unclassified: false,
    };
  }

  if (moneyEquals(stored, TEMU_KNOWN_VAT_INCLUSIVE_THIRD_PARTY)) {
    return {
      postageGross: roundMoney(stored),
      source: "stored_already_inclusive",
      reason:
        "Stored postage is £2.69, the known VAT-inclusive third-party flat, so VAT is not added again.",
      hasLabelRefund: false,
      unclassified: false,
    };
  }

  const orderNumber = input.orderNumber?.trim() ?? "";
  if (
    orderNumber === "#2127" &&
    moneyEquals(stored, TEMU_KNOWN_VAT_INCLUSIVE_2127)
  ) {
    return {
      postageGross: roundMoney(stored),
      source: "stored_already_inclusive",
      reason:
        "Stored postage is £2.58 for #2127, the known VAT-inclusive off-balance Temu label, so VAT is not added again.",
      hasLabelRefund: false,
      unclassified: false,
    };
  }

  if (
    orderNumber === "#3073" &&
    moneyEquals(stored, TEMU_KNOWN_VAT_INCLUSIVE_3073)
  ) {
    return {
      postageGross: roundMoney(stored),
      source: "stored_already_inclusive",
      reason:
        "Stored postage is £2.71 for #3073, which equals its VAT-inclusive Temu label total, so VAT is not added again.",
      hasLabelRefund: false,
      unclassified: false,
    };
  }

  const override = temuManualPostageOverride(input.temuOrderId);
  if (override && moneyEquals(stored, override.postageGross)) {
    return {
      postageGross: override.postageGross,
      source: "stored_already_inclusive",
      reason: override.reason,
      hasLabelRefund: false,
      unclassified: false,
    };
  }

  // Typical Temu buy-shipping estimates are stored excluding VAT, e.g. 2.16
  // which is 2.59 / 1.2. Amounts that already match a common VAT-inclusive
  // label cannot be classified with certainty without a settlement row.
  const inclusiveLooking = [2.52, 2.58, 2.59, 2.71, 3.0];
  if (inclusiveLooking.some((amount) => moneyEquals(stored, amount))) {
    return {
      postageGross: roundMoney(stored),
      source: "stored_unclassified",
      reason: `Stored postage ${roundMoney(stored).toFixed(2)} could be VAT-inclusive or exclusive and no Temu label charge is linked, so today's stored figure is kept.`,
      hasLabelRefund: false,
      unclassified: true,
    };
  }

  return {
    postageGross: roundMoney(stored * (1 + PRODUCT_COST_VAT_RATE)),
    source: "stored_plus_vat",
    reason: `Stored postage ${roundMoney(stored).toFixed(2)} is treated as excluding VAT, so 20% is added.`,
    hasLabelRefund: false,
    unclassified: false,
  };
}

export function resolveTemuProfitPostage(
  input: TemuProfitPostageInput,
): TemuProfitPostageResult {
  if (!isTemuProfitFixOrder(input)) {
    return {
      postageGross: input.shippingLabelCost ?? null,
      source: "legacy",
      reason: "Order is outside the Temu profit fix window, so today's postage is kept.",
      hasLabelRefund: false,
      unclassified: false,
    };
  }

  const settled = isTemuOrderSettled(input);
  if (settled) {
    return resolveSettledTemuPostage(input);
  }

  const labelPostage = labelPostageFromSignedTotals(input.temuLabelSignedTotals);
  if (labelPostage) {
    return {
      postageGross: labelPostage.postageGross,
      source: "temu_label",
      reason:
        "Unsettled order already has a Temu label charge in the finance report, so that VAT-inclusive amount is used.",
      hasLabelRefund: labelPostage.hasLabelRefund,
      unclassified: false,
    };
  }

  return classifyUnsettledStoredPostage(input);
}

export function temuProfitPostageForOrder(
  order: TemuProfitPostageInput,
): TemuProfitPostageResult {
  return resolveTemuProfitPostage(order);
}
