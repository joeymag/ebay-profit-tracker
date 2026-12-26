import type { StoredOrder } from "@/lib/orders/types";

function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

export function orderRefundAmount(
  order: Pick<StoredOrder, "refundAmount"> | { refundAmount?: number | null },
): number {
  const amount = Number(order.refundAmount ?? 0);
  if (!Number.isFinite(amount) || amount <= 0) {
    return 0;
  }
  return roundMoney(amount);
}

export function orderNetRevenue(
  order: Pick<StoredOrder, "revenue" | "refundAmount">,
): number {
  return roundMoney(order.revenue - orderRefundAmount(order));
}

export function isOrderFullyRefunded(
  order: Pick<StoredOrder, "revenue" | "refundAmount" | "financialStatus">,
): boolean {
  const status = order.financialStatus.trim().toLowerCase();
  if (status === "refunded") {
    return true;
  }
  const refund = orderRefundAmount(order);
  return refund > 0 && refund + 0.009 >= order.revenue;
}

export function isOrderPartiallyRefunded(
  order: Pick<StoredOrder, "revenue" | "refundAmount" | "financialStatus">,
): boolean {
  if (isOrderFullyRefunded(order)) {
    return false;
  }
  const status = order.financialStatus.trim().toLowerCase();
  return status === "partially_refunded" || orderRefundAmount(order) > 0;
}

export function refundStatusForAmount(
  revenue: number,
  refundAmount: number,
  currentStatus: string,
): string {
  if (refundAmount <= 0) {
    return currentStatus;
  }
  if (refundAmount + 0.009 >= revenue) {
    return "refunded";
  }
  return "partially_refunded";
}
