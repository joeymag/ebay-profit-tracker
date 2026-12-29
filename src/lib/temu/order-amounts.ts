import { TemuApiError, temuCallFlat } from "@/lib/temu/client";
import type { TemuCredentials } from "@/lib/temu/config";
import {
  temuMinorToMajor,
  type TemuMoney,
  roundTemuMoney,
} from "@/lib/temu/money";

export const TEMU_AMOUNT_CALCULATING = 140020008;
export const TEMU_AMOUNT_NOT_APPLICABLE = 140020015;

export type TemuNormalizedAmount = {
  source: "v2" | "v1";
  payout: number | null;
  deduction: number | null;
  customerPaid: number | null;
  retailGross: number | null;
  tax: number | null;
  shippingCharged: number | null;
  calculating: boolean;
  raw: unknown;
};

type AmountResult = {
  parentOrderMap?: Record<string, unknown> & {
    salesProceeds?: Record<string, TemuMoney | undefined>;
    customerPaid?: TemuMoney | Record<string, TemuMoney | undefined>;
    estimatedRevenue?: TemuMoney;
    estimatedRevenueDeduction?: TemuMoney;
    taxTotal?: TemuMoney;
    taxTotalAfterDiscount?: TemuMoney;
    retailPriceTotalTaxIncl?: TemuMoney;
    shippingAmountTotal?: TemuMoney;
    shipAmountTotalTaxIncl?: TemuMoney;
    shipTaxAmount?: TemuMoney;
  };
  orderList?: unknown[];
  warning?: unknown;
};

function moneyField(value: unknown): number | null {
  if (value == null) return null;
  if (typeof value === "number" || typeof value === "string") {
    const amount = temuMinorToMajor(value);
    return amount;
  }
  if (typeof value === "object" && value && "amount" in value) {
    return temuMinorToMajor(value as TemuMoney);
  }
  return null;
}

function firstPositive(...values: Array<number | null | undefined>): number | null {
  for (const value of values) {
    if (value != null && value > 0) return roundTemuMoney(value);
  }
  for (const value of values) {
    if (value != null) return roundTemuMoney(value);
  }
  return null;
}

export function normalizeTemuAmount(
  result: AmountResult,
  source: "v2" | "v1",
): TemuNormalizedAmount {
  const parent = result.parentOrderMap ?? {};
  const sales = parent.salesProceeds ?? {};
  const customerPaidObj =
    parent.customerPaid &&
    typeof parent.customerPaid === "object" &&
    "customerPaidTotal" in parent.customerPaid
      ? (parent.customerPaid as Record<string, TemuMoney | undefined>)
      : null;

  const payout = firstPositive(
    moneyField(sales.estimatedSettlementTotal),
    moneyField(parent.estimatedRevenue),
  );
  const deduction = firstPositive(
    moneyField(sales.estimatedDeduction),
    moneyField(parent.estimatedRevenueDeduction),
  );
  const customerPaid = firstPositive(
    moneyField(customerPaidObj?.customerPaidTotal),
    moneyField(parent.customerPaid),
  );
  const retailIncl = firstPositive(
    moneyField(customerPaidObj?.retailPriceTotalTaxIncl),
    moneyField(parent.retailPriceTotalTaxIncl),
    moneyField(sales.basePriceTotal),
  );
  const shippingIncl = firstPositive(
    moneyField(customerPaidObj?.shippingTotalTaxIncl),
    moneyField(parent.shipAmountTotalTaxIncl),
    moneyField(parent.shippingAmountTotal) != null &&
      moneyField(parent.shipTaxAmount) != null
      ? roundTemuMoney(
          (moneyField(parent.shippingAmountTotal) ?? 0) +
            (moneyField(parent.shipTaxAmount) ?? 0),
        )
      : moneyField(parent.shippingAmountTotal),
  );
  const tax = firstPositive(
    moneyField(sales.productTax) != null || moneyField(sales.shippingTax) != null
      ? roundTemuMoney(
          (moneyField(sales.productTax) ?? 0) + (moneyField(sales.shippingTax) ?? 0),
        )
      : null,
    moneyField(parent.taxTotalAfterDiscount),
    moneyField(parent.taxTotal),
  );
  const retailGross =
    retailIncl != null || shippingIncl != null
      ? roundTemuMoney((retailIncl ?? 0) + (shippingIncl ?? 0))
      : customerPaid;

  return {
    source,
    payout,
    deduction,
    customerPaid,
    retailGross,
    tax,
    shippingCharged: shippingIncl,
    calculating: false,
    raw: result,
  };
}

function isCalculatingError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /140020008|still undergoing system calculation|try again later/i.test(
    message,
  );
}

function isSkippableAmountError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /not applicable|don't have this api access|invalid param|BUSINESS_SERVICE_ERROR|140020015/i.test(
    message,
  );
}

export async function fetchTemuOrderAmount(
  credentials: TemuCredentials,
  parentOrderSn: string,
): Promise<TemuNormalizedAmount> {
  const attempts: Array<"v2" | "v1"> = ["v2", "v1"];
  let lastError: unknown = null;
  for (const source of attempts) {
    const type =
      source === "v2" ? "temu.order.amount.v2.query" : "bg.order.amount.query";
    try {
      const result = await temuCallFlat<AmountResult>(credentials, type, {
        parentOrderSn,
      });
      const normalized = normalizeTemuAmount(result, source);
      if (
        (normalized.payout ?? 0) > 0 ||
        (normalized.retailGross ?? 0) > 0 ||
        (normalized.tax ?? 0) > 0
      ) {
        return normalized;
      }
      lastError = new TemuApiError("Temu amount fields were empty.");
    } catch (error) {
      lastError = error;
      if (isCalculatingError(error)) {
        return {
          source,
          payout: null,
          deduction: null,
          customerPaid: null,
          retailGross: null,
          tax: null,
          shippingCharged: null,
          calculating: true,
          raw: { error: error instanceof Error ? error.message : String(error) },
        };
      }
      if (error instanceof TemuApiError && isSkippableAmountError(error)) {
        continue;
      }
      throw error;
    }
  }
  if (lastError) throw lastError;
  throw new TemuApiError("Temu did not return order amounts.");
}

export function temuFeeFromBuyerAndPayout(
  buyerGross: number | null,
  payout: number | null,
): number | null {
  if (buyerGross == null || payout == null || payout <= 0) return null;
  return roundTemuMoney(Math.max(0, buyerGross - payout));
}
