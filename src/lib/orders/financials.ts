import { isOrderCostsIncomplete, type CostCompletenessInput } from "@/lib/orders/cost-completeness";
import { effectiveProductCost } from "@/lib/orders/product-cost-vat";
import { computePlatformFee } from "@/lib/orders/platform-fees";
import { orderNetRevenue } from "@/lib/orders/refunds";
import type { StoredOrder } from "@/lib/orders/types";

export function computeOrderFinancials(
  order: CostCompletenessInput &
    Pick<StoredOrder, "revenue"> & { refundAmount?: number | null },
): Pick<StoredOrder, "platformFee" | "cost" | "profit"> {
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

  if (isOrderCostsIncomplete(order)) {
    return { platformFee, cost: null, profit: null };
  }

  const productCostTotal = effectiveProductCost(order.productCost, order.tags);

  const cost =
    (productCostTotal ?? 0) +
    (order.shippingLabelCost ?? 0) +
    (platformFee ?? 0);
  const profit = orderNetRevenue({
    revenue: order.revenue,
    refundAmount: order.refundAmount ?? 0,
  }) - cost;

  return { platformFee, cost, profit };
}

export function withComputedFinancials(order: StoredOrder): StoredOrder {
  const { platformFee, cost, profit } = computeOrderFinancials(order);
  return { ...order, platformFee, cost, profit };
}
