import { withComputedFinancials } from "@/lib/orders/financials";
import { refundStatusForAmount } from "@/lib/orders/refunds";
import { getOrderFromSupabase } from "@/lib/orders/supabase-store";
import type { StoredOrder } from "@/lib/orders/types";
import { createSupabaseAdmin } from "@/lib/supabase/client";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import { refreshTouchedTemuOrdersByShopifyId } from "@/lib/temu/refresh-order-financials";

export async function applyRefundsToStoredOrders(
  refundedOrders: StoredOrder[],
): Promise<number> {
  if (!isSupabaseConfigured() || refundedOrders.length === 0) {
    return 0;
  }

  const supabase = createSupabaseAdmin();
  let updated = 0;

  for (const incoming of refundedOrders) {
    if (incoming.cancelledAt) {
      continue;
    }
    const refundAmount = incoming.refundAmount ?? 0;
    if (refundAmount <= 0) {
      continue;
    }

    const existing = await getOrderFromSupabase(incoming.shopifyId);
    if (!existing) {
      continue;
    }
    if (
      Math.abs((existing.refundAmount ?? 0) - refundAmount) < 0.009 &&
      existing.financialStatus ===
        refundStatusForAmount(
          existing.revenue,
          refundAmount,
          existing.financialStatus,
        )
    ) {
      continue;
    }

    const financialStatus = refundStatusForAmount(
      existing.revenue,
      refundAmount,
      incoming.financialStatus,
    );
    const computed = withComputedFinancials({
      ...existing,
      refundAmount,
      refundedAt: incoming.refundedAt ?? existing.refundedAt,
      financialStatus,
    });

    const { error } = await supabase
      .from("orders")
      .update({
        refund_amount: refundAmount,
        refunded_at: incoming.refundedAt ?? existing.refundedAt,
        financial_status: financialStatus,
        cost: computed.cost,
        profit: computed.profit,
      })
      .eq("shopify_id", incoming.shopifyId);

    if (error) {
      throw new Error(error.message);
    }
    updated += 1;
    if (existing.tags?.toLowerCase().includes("temu")) {
      await refreshTouchedTemuOrdersByShopifyId([existing.shopifyId]);
    }
  }

  return updated;
}
