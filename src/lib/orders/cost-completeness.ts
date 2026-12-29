import { isAmazonFeesPostageInScope } from "@/lib/orders/amazon-fees-postage-cutoff";
import {
  isAmazonProfitOrder,
  resolveAmazonTrackerFee,
  resolveAmazonTrackerPostage,
} from "@/lib/orders/amazon-profit";
import { getSalesChannel } from "@/lib/orders/channel";
import type { StoredOrder } from "@/lib/orders/types";
import {
  isTemuProfitFixOrder,
  resolveTemuProfitPostage,
} from "@/lib/temu/profit-postage";

export type CostCompletenessInput = Pick<
  StoredOrder,
  | "productCost"
  | "shippingLabelCost"
  | "tags"
  | "ebayFeeRate"
  | "ebayAdsFeeRate"
  | "ebayFeesActual"
  | "ebayAdsFeeActual"
> & {
  amazonFeesActual?: number | null;
  amazonFeesDeferred?: number | null;
  amazonLabelCost?: number | null;
  amazonLabelStatus?: StoredOrder["amazonLabelStatus"];
  amazonPostageSource?: StoredOrder["amazonPostageSource"];
  amazonFba?: boolean | null;
  amazonReturnLabelCost?: number | null;
  ignoreAmazonFeesPostageCutoff?: boolean;
  shippingLabelGid?: string | null;
  fulfillmentStatus?: string | null;
  cancelledAt?: string | null;
  financialStatus?: string | null;
  trackingNumbers?: string[] | null;
  shipmentStatus?: string | null;
  temuFeesActual?: number | null;
  temuAdjustmentActual?: number | null;
  /** When omitted, missing eBay order ID is not reported (e.g. pricing helpers). */
  ebayOrderId?: string | null;
  createdAt?: string | null;
  orderNumber?: string | null;
  temuOrderId?: string | null;
  temuSettledAt?: string | null;
  temuSettlementPaymentExists?: boolean | null;
  temuLabelSignedTotals?: number[] | null;
  temuPostageGross?: number | null;
};

export type OrderCostFieldStatus = {
  isEbay: boolean;
  ebayOrderIdMissing: boolean;
  productCostMissing: boolean;
  postageMissing: boolean;
  ebayFeeMissing: boolean;
  ebayAdsFeeMissing: boolean;
  amazonFeeMissing: boolean;
};

function postageMissingForOrder(order: CostCompletenessInput): boolean {
  if (isAmazonProfitOrder(order)) {
    if (
      !isAmazonFeesPostageInScope(
        order.createdAt,
        Boolean(order.ignoreAmazonFeesPostageCutoff),
      )
    ) {
      return order.shippingLabelCost == null;
    }
    return resolveAmazonTrackerPostage(order).postage == null;
  }
  if (!isTemuProfitFixOrder(order)) {
    return order.shippingLabelCost == null;
  }
  if (order.temuPostageGross != null) {
    return false;
  }
  return resolveTemuProfitPostage(order).postageGross == null;
}

export function getOrderCostFieldStatus(
  order: CostCompletenessInput,
): OrderCostFieldStatus {
  const isEbay = getSalesChannel(order.tags) === "eBay";
  const hasActualEbayFees =
    order.ebayFeesActual != null && order.ebayFeesActual >= 0;
  const ebayOrderIdMissing =
    isEbay &&
    order.ebayOrderId !== undefined &&
    !order.ebayOrderId?.trim();

  return {
    isEbay,
    ebayOrderIdMissing,
    productCostMissing: order.productCost == null,
    postageMissing: postageMissingForOrder(order),
    ebayFeeMissing: isEbay && !ebayOrderIdMissing && !hasActualEbayFees,
    ebayAdsFeeMissing: false,
    amazonFeeMissing:
      isAmazonProfitOrder(order) &&
      isAmazonFeesPostageInScope(
        order.createdAt,
        Boolean(order.ignoreAmazonFeesPostageCutoff),
      ) &&
      resolveAmazonTrackerFee(order).fee == null,
  };
}

export function getMissingOrderCosts(order: CostCompletenessInput): string[] {
  const status = getOrderCostFieldStatus(order);
  const missingCosts: string[] = [];

  if (status.productCostMissing) {
    missingCosts.push("Product cost");
  }

  if (status.postageMissing) {
    missingCosts.push("Postage cost");
  }

  if (status.amazonFeeMissing) {
    missingCosts.push("Amazon fee");
  }

  if (status.ebayOrderIdMissing) {
    missingCosts.push("eBay order ID (re-sync orders from Shopify)");
  } else if (status.ebayFeeMissing) {
    missingCosts.push("eBay fees (sync from Settings)");
  }

  return missingCosts;
}

export function isOrderCostsIncomplete(order: CostCompletenessInput): boolean {
  return getMissingOrderCosts(order).length > 0;
}
