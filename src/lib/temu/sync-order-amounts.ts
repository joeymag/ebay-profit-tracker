import { createSupabaseAdmin } from "@/lib/supabase/client";
import type { Database } from "@/lib/supabase/database.types";
import { fetchTemuOrderAmount, temuFeeFromBuyerAndPayout } from "@/lib/temu/order-amounts";
import { roundTemuMoney } from "@/lib/temu/money";
import { refreshTouchedTemuOrdersByShopifyId } from "@/lib/temu/refresh-order-financials";
import { getStoredTemuCredentials } from "@/lib/temu/token-store";

const RETRY_MS = 6 * 60 * 60 * 1000;
const LOOKUP_DELAY_MS = 80;

type AmountOrderRow = {
  shopify_id: number;
  order_number: string;
  temu_order_id: string | null;
  revenue: number;
  tax: number;
  shipping_charged: number;
  temu_payout_actual: number | null;
  temu_settled_at: string | null;
  temu_revenue_original: number | null;
  temu_amount_retry_at: string | null;
  ebay_order_id: string | null;
  amazon_order_id: string | null;
};

export type TemuAmountSyncResult = {
  lookedUp: number;
  updated: number;
  skipped: number;
  calculating: number;
  failed: number;
  revenueFixed: Array<{
    orderNumber: string;
    temuOrderId: string;
    from: number;
    to: number;
    reason: string;
  }>;
  errors: string[];
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function buyerGross(amount: {
  retailGross: number | null;
  customerPaid: number | null;
}): number | null {
  if (amount.retailGross != null && amount.retailGross > 0) return amount.retailGross;
  if (amount.customerPaid != null && amount.customerPaid > 0) return amount.customerPaid;
  return amount.retailGross ?? amount.customerPaid;
}

export async function syncTemuOrderAmounts(options?: {
  onlyMissing?: boolean;
  limit?: number;
  temuOrderIds?: string[];
}): Promise<TemuAmountSyncResult> {
  const credentials = await getStoredTemuCredentials();
  const result: TemuAmountSyncResult = {
    lookedUp: 0,
    updated: 0,
    skipped: 0,
    calculating: 0,
    failed: 0,
    revenueFixed: [],
    errors: [],
  };
  if (!credentials) {
    result.errors.push("Temu is not connected.");
    return result;
  }

  const supabase = createSupabaseAdmin();
  const rows: AmountOrderRow[] = [];
  for (let from = 0; from < 10000; from += 1000) {
    let query = supabase
      .from("orders")
      .select(
        "shopify_id, order_number, temu_order_id, revenue, tax, shipping_charged, temu_payout_actual, temu_settled_at, temu_revenue_original, temu_amount_retry_at, ebay_order_id, amazon_order_id",
      )
      .not("temu_order_id", "is", null)
      .is("ebay_order_id", null)
      .is("amazon_order_id", null)
      .order("created_at", { ascending: false })
      .range(from, from + 999);
    if (options?.temuOrderIds?.length) {
      query = query.in("temu_order_id", options.temuOrderIds);
    }
    const { data, error } = await query;
    if (error) throw new Error(error.message);
    const page = (data ?? []) as AmountOrderRow[];
    rows.push(...page);
    if (page.length < 1000) break;
  }

  const now = Date.now();
  const limit = options?.limit ?? rows.length;
  const touchedShopifyIds: number[] = [];
  for (const row of rows) {
    if (result.lookedUp >= limit) break;
    const temuOrderId = row.temu_order_id?.trim();
    if (!temuOrderId) continue;
    if (row.ebay_order_id || row.amazon_order_id) {
      result.skipped += 1;
      continue;
    }
    const retryAt = row.temu_amount_retry_at
      ? Date.parse(row.temu_amount_retry_at)
      : 0;
    if (retryAt && retryAt > now) {
      result.skipped += 1;
      continue;
    }
    if (
      options?.onlyMissing &&
      row.temu_payout_actual != null &&
      Number(row.tax) > 0 &&
      !retryAt
    ) {
      result.skipped += 1;
      continue;
    }

    result.lookedUp += 1;
    try {
      await sleep(LOOKUP_DELAY_MS);
      const amount = await fetchTemuOrderAmount(credentials, temuOrderId);
      if (amount.calculating) {
        result.calculating += 1;
        await supabase
          .from("orders")
          .update({
            temu_amount_retry_at: new Date(now + RETRY_MS).toISOString(),
          })
          .eq("shopify_id", row.shopify_id)
          .eq("temu_order_id", temuOrderId);
        continue;
      }

      const retailGross = buyerGross(amount);
      const settledPayout =
        row.temu_settled_at && row.temu_payout_actual != null
          ? Number(row.temu_payout_actual)
          : amount.payout;
      const fee = temuFeeFromBuyerAndPayout(retailGross, settledPayout);
      const patch: Database["public"]["Tables"]["orders"]["Update"] = {
        temu_customer_paid: amount.customerPaid,
        temu_retail_gross: retailGross,
        temu_amount_retry_at: null,
        temu_fees_synced_at: new Date().toISOString(),
      };
      if (!row.temu_settled_at && amount.payout != null && amount.payout > 0) {
        patch.temu_payout_actual = amount.payout;
      }
      if (fee != null) patch.temu_fees_actual = fee;
      const storedTax = Number(row.tax);
      if (amount.tax != null && amount.tax > storedTax + 0.009) {
        patch.tax = amount.tax;
      } else if (
        storedTax === 0 &&
        retailGross != null &&
        retailGross > 0
      ) {
        patch.tax = roundTemuMoney(retailGross / 6);
      }
      if (fee == null) {
        patch.temu_fees_actual = null;
      }
      if (
        amount.shippingCharged != null &&
        amount.shippingCharged > 0 &&
        Number(row.shipping_charged) === 0
      ) {
        patch.shipping_charged = amount.shippingCharged;
      }

      const payoutForRevenueCheck =
        row.temu_payout_actual != null
          ? Number(row.temu_payout_actual)
          : amount.payout;
      const storedRevenue = Number(row.revenue);
      const correctedRevenue =
        retailGross != null && payoutForRevenueCheck != null
          ? Math.max(retailGross, payoutForRevenueCheck)
          : (retailGross ?? payoutForRevenueCheck);
      if (
        payoutForRevenueCheck != null &&
        storedRevenue + 0.009 < payoutForRevenueCheck &&
        correctedRevenue != null &&
        correctedRevenue > storedRevenue + 0.009
      ) {
        if (row.temu_revenue_original == null) {
          patch.temu_revenue_original = storedRevenue;
        }
        patch.revenue = correctedRevenue;
        result.revenueFixed.push({
          orderNumber: row.order_number,
          temuOrderId,
          from: storedRevenue,
          to: correctedRevenue,
          reason:
            "Stored revenue was below Temu's settled payout. Replaced with the VAT-inclusive retail total, or the settled payout when the amount API no longer returned the original sale.",
        });
      }

      const { error } = await supabase
        .from("orders")
        .update(patch)
        .eq("shopify_id", row.shopify_id)
        .eq("temu_order_id", temuOrderId)
        .is("ebay_order_id", null)
        .is("amazon_order_id", null);
      if (error) throw new Error(error.message);
      result.updated += 1;
      touchedShopifyIds.push(row.shopify_id);
    } catch (error) {
      result.failed += 1;
      const message =
        error instanceof Error ? error.message : "Temu amount lookup failed.";
      result.errors.push(`${temuOrderId}: ${message}`);
      await supabase
        .from("orders")
        .update({
          temu_amount_retry_at: new Date(now + RETRY_MS).toISOString(),
        })
        .eq("shopify_id", row.shopify_id)
        .eq("temu_order_id", temuOrderId);
    }
  }

  if (touchedShopifyIds.length) {
    await refreshTouchedTemuOrdersByShopifyId(touchedShopifyIds);
  }

  return result;
}

export function nextTemuRetryAt(from = Date.now()): string {
  return new Date(from + RETRY_MS).toISOString();
}

export { roundTemuMoney };
