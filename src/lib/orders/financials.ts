import {
  amazonReturnPostage,
  isAmazonProfitOrder,
  resolveAmazonTrackerPostage,
} from "@/lib/orders/amazon-profit";
import { isOrderCostsIncomplete, type CostCompletenessInput } from "@/lib/orders/cost-completeness";
import { effectiveProductCost } from "@/lib/orders/product-cost-vat";
import { computePlatformFee } from "@/lib/orders/platform-fees";
import { orderNetRevenue } from "@/lib/orders/refunds";
import type { StoredOrder } from "@/lib/orders/types";
import { roundMoney } from "@/lib/quickbooks/money";
import {
  isTemuOrderSettled,
  isTemuProfitFixOrder,
  resolveTemuProfitPostage,
} from "@/lib/temu/profit-postage";

export type OrderFinancialsInput = CostCompletenessInput &
  Pick<StoredOrder, "revenue"> & {
    refundAmount?: number | null;
    createdAt?: string | null;
    orderNumber?: string | null;
    temuOrderId?: string | null;
    temuPayoutActual?: number | null;
    temuRefundActual?: number | null;
    temuSettledAt?: string | null;
    temuSettlementPaymentExists?: boolean | null;
    temuSettlementRefund?: number | null;
    temuLabelSignedTotals?: number[] | null;
    temuAdjustmentActual?: number | null;
    amazonFeesDeferred?: number | null;
    amazonFeeStatus?: StoredOrder["amazonFeeStatus"];
    amazonLabelCost?: number | null;
    amazonLabelStatus?: StoredOrder["amazonLabelStatus"];
    amazonPostageSource?: StoredOrder["amazonPostageSource"];
    amazonFba?: boolean | null;
    amazonReturnLabelCost?: number | null;
    ignoreAmazonFeesPostageCutoff?: boolean;
  };

function computeLegacyOrderFinancials(
  order: OrderFinancialsInput,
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
    order.amazonFeesDeferred,
    order.createdAt,
    Boolean(
      (order as { ignoreAmazonFeesPostageCutoff?: boolean })
        .ignoreAmazonFeesPostageCutoff,
    ),
  );

  if (isOrderCostsIncomplete(order)) {
    return { platformFee, cost: null, profit: null };
  }

  const productCostTotal = effectiveProductCost(order.productCost, order.tags);
  const amazonPostage = isAmazonProfitOrder(order)
    ? resolveAmazonTrackerPostage(order).postage
    : order.shippingLabelCost;
  if (isAmazonProfitOrder(order) && (platformFee == null || amazonPostage == null)) {
    return { platformFee, cost: null, profit: null };
  }

  const returnPostage = isAmazonProfitOrder(order)
    ? amazonReturnPostage(order)
    : 0;
  const cost =
    (productCostTotal ?? 0) +
    (amazonPostage ?? 0) +
    returnPostage +
    (platformFee ?? 0);
  const profit = orderNetRevenue({
    revenue: order.revenue,
    refundAmount: order.refundAmount ?? 0,
  }) - cost;

  return { platformFee, cost, profit };
}

function temuSettlementRefundAmount(order: {
  temuSettlementRefund?: number | null;
  temuRefundActual?: number | null;
}): number {
  if (order.temuSettlementRefund != null && Number.isFinite(order.temuSettlementRefund)) {
    return Math.max(0, order.temuSettlementRefund);
  }
  if (order.temuRefundActual != null && Number.isFinite(order.temuRefundActual)) {
    return Math.max(0, order.temuRefundActual);
  }
  return 0;
}

export function computeOrderFinancials(
  order: OrderFinancialsInput,
): Pick<StoredOrder, "platformFee" | "cost" | "profit"> {
  if (!isTemuProfitFixOrder(order)) {
    return computeLegacyOrderFinancials(order);
  }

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
    order.amazonFeesDeferred,
    order.createdAt,
  );

  const postage = resolveTemuProfitPostage(order);
  if (order.productCost == null || postage.postageGross == null) {
    return { platformFee, cost: null, profit: null };
  }

  const productCostTotal = effectiveProductCost(order.productCost, order.tags) ?? 0;
  const settled = isTemuOrderSettled(order);

  if (settled) {
    const payout = order.temuPayoutActual;
    if (payout == null || !Number.isFinite(payout)) {
      return { platformFee, cost: null, profit: null };
    }
    const cost = roundMoney(productCostTotal + postage.postageGross);
    const profit = roundMoney(
      payout - temuSettlementRefundAmount(order) - cost,
    );
    return { platformFee, cost, profit };
  }

  const fee = platformFee ?? 0;
  const cost = roundMoney(productCostTotal + postage.postageGross + fee);
  const profit = roundMoney(
    orderNetRevenue({
      revenue: order.revenue,
      refundAmount: order.refundAmount ?? 0,
    }) - cost,
  );

  return { platformFee, cost, profit };
}

export function withComputedFinancials(order: StoredOrder): StoredOrder {
  const { platformFee, cost, profit } = computeOrderFinancials(order);
  const postage = isTemuProfitFixOrder(order)
    ? resolveTemuProfitPostage(order)
    : null;
  return {
    ...order,
    platformFee,
    cost,
    profit,
    ...(postage
      ? {
          temuPostageGross: postage.postageGross,
          temuPostageSource: postage.source,
          temuPostageReason: postage.reason,
          temuPostageUnclassified: postage.unclassified,
        }
      : {}),
  };
}

export function orderDisplayPostage(
  order: Pick<
    StoredOrder,
    | "shippingLabelCost"
    | "tags"
    | "createdAt"
    | "orderNumber"
    | "temuOrderId"
    | "temuSettledAt"
    | "temuSettlementPaymentExists"
    | "temuLabelSignedTotals"
    | "temuPostageGross"
    | "amazonFeesActual"
    | "amazonFeesDeferred"
    | "amazonLabelCost"
    | "amazonLabelStatus"
    | "amazonPostageSource"
    | "amazonFba"
    | "shippingLabelGid"
    | "fulfillmentStatus"
    | "cancelledAt"
    | "financialStatus"
    | "trackingNumbers"
    | "shipmentStatus"
  >,
): number | null {
  if (isAmazonProfitOrder(order)) {
    return resolveAmazonTrackerPostage(order).postage;
  }
  if (!isTemuProfitFixOrder(order)) {
    return order.shippingLabelCost;
  }
  if (order.temuPostageGross != null) {
    return order.temuPostageGross;
  }
  return resolveTemuProfitPostage(order).postageGross;
}

export function orderProfitBasisRevenue(
  order: Pick<
    StoredOrder,
    | "revenue"
    | "refundAmount"
    | "tags"
    | "createdAt"
    | "temuSettledAt"
    | "temuSettlementPaymentExists"
    | "temuPayoutActual"
    | "temuRefundActual"
    | "temuSettlementRefund"
  >,
): number {
  if (
    isTemuProfitFixOrder(order) &&
    isTemuOrderSettled(order) &&
    order.temuPayoutActual != null
  ) {
    return roundMoney(
      order.temuPayoutActual - temuSettlementRefundAmount(order),
    );
  }
  return orderNetRevenue(order);
}

export function isSettledTemuProfitOrder(
  order: Pick<
    StoredOrder,
    "tags" | "createdAt" | "temuSettledAt" | "temuSettlementPaymentExists"
  >,
): boolean {
  return isTemuProfitFixOrder(order) && isTemuOrderSettled(order);
}

export function temuFeeDisplayNote(
  order: Pick<
    StoredOrder,
    "tags" | "createdAt" | "temuSettledAt" | "temuSettlementPaymentExists"
  >,
): string | null {
  if (!isSettledTemuProfitOrder(order)) return null;
  return "Already included in the settled payout";
}