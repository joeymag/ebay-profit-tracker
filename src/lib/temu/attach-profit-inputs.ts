import { getSalesChannel } from "@/lib/orders/channel";
import type { StoredOrder } from "@/lib/orders/types";
import { roundMoney } from "@/lib/quickbooks/money";
import { createSupabaseAdmin } from "@/lib/supabase/client";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import { allocateSignedTotal } from "@/lib/temu/label-postage";
import {
  isTemuProfitFixOrder,
  resolveTemuProfitPostage,
} from "@/lib/temu/profit-postage";
import { splitTemuOrderIds } from "@/lib/temu/settlement-report-csv";

type SettlementLiteRow = {
  temu_order_id: string | null;
  transaction_type: string;
  linked_by: string | null;
  total: number | string;
  external_id?: string | null;
};

export type TemuSettlementProfitIndex = {
  payments: Map<string, number>;
  refunds: Map<string, number>;
  labels: Map<string, number[]>;
};

function money(value: number | string | null | undefined): number {
  const amount = Number(value ?? 0);
  return Number.isFinite(amount) ? roundMoney(amount) : 0;
}

function isLabelRow(row: SettlementLiteRow): boolean {
  return (
    (row.transaction_type === "Shipping label purchase" ||
      row.transaction_type === "Shipping label purchase adjustment") &&
    row.linked_by === "csv_order_id"
  );
}

function baseLabelKey(externalId: string | null | undefined): string {
  const value = externalId?.trim() ?? "";
  return value.replace(/:PO-.*$/i, "");
}

function alreadySplitExternalId(externalId: string | null | undefined): boolean {
  return /:PO-/i.test(externalId?.trim() ?? "");
}

/**
 * Index CSV-linked Temu labels. A shared label (comma-separated Order ID, or
 * the same unsplit related ID stored against two orders at the full amount)
 * is split with the same pence allocation QuickBooks uses, so £3.42 is not
 * counted twice.
 */
export function indexTemuLabelSignedTotals(
  rows: SettlementLiteRow[],
): Map<string, number[]> {
  const labels = new Map<string, number[]>();
  const unsplitGroups = new Map<
    string,
    Array<{ orderIds: string[]; signedTotal: number }>
  >();

  const push = (temuOrderId: string, signedTotal: number) => {
    const current = labels.get(temuOrderId) ?? [];
    current.push(roundMoney(signedTotal));
    labels.set(temuOrderId, current);
  };

  for (const row of rows) {
    if (!isLabelRow(row)) continue;
    const orderIds = splitTemuOrderIds(row.temu_order_id ?? "");
    if (orderIds.length === 0) continue;
    if (orderIds.length > 1) {
      for (const part of allocateSignedTotal(money(row.total), orderIds)) {
        push(part.temuOrderId, part.signedTotal);
      }
      continue;
    }
    if (alreadySplitExternalId(row.external_id)) {
      push(orderIds[0]!, money(row.total));
      continue;
    }
    const key = `${row.transaction_type}|${baseLabelKey(row.external_id)}|${money(row.total)}`;
    const group = unsplitGroups.get(key) ?? [];
    group.push({ orderIds, signedTotal: money(row.total) });
    unsplitGroups.set(key, group);
  }

  for (const group of unsplitGroups.values()) {
    const orderIds = [
      ...new Set(group.flatMap((item) => item.orderIds)),
    ];
    if (orderIds.length > 1) {
      const signedTotal = group[0]!.signedTotal;
      for (const part of allocateSignedTotal(signedTotal, orderIds)) {
        push(part.temuOrderId, part.signedTotal);
      }
      continue;
    }
    for (const item of group) {
      push(item.orderIds[0]!, item.signedTotal);
    }
  }

  return labels;
}

export async function loadTemuSettlementProfitIndex(
  temuOrderIds: string[],
): Promise<TemuSettlementProfitIndex> {
  const payments = new Map<string, number>();
  const refunds = new Map<string, number>();
  const ids = [...new Set(temuOrderIds.map((id) => id.trim()).filter(Boolean))];
  if (!ids.length || !isSupabaseConfigured()) {
    return { payments, refunds, labels: new Map() };
  }

  const supabase = createSupabaseAdmin();
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200);
    for (let from = 0; from < 5000; from += 1000) {
      const { data, error } = await supabase
        .from("temu_settlement_transactions")
        .select("temu_order_id, transaction_type, linked_by, total, external_id")
        .in("temu_order_id", chunk)
        .range(from, from + 999);
      if (error) throw new Error(error.message);
      const page = (data ?? []) as SettlementLiteRow[];
      for (const row of page) {
        const temuOrderId = row.temu_order_id?.trim();
        if (!temuOrderId) continue;
        if (row.transaction_type === "Order Payment") {
          payments.set(temuOrderId, money(row.total));
        }
        if (row.transaction_type === "Refund") {
          refunds.set(
            temuOrderId,
            roundMoney((refunds.get(temuOrderId) ?? 0) + Math.abs(money(row.total))),
          );
        }
      }
      if (page.length < 1000) break;
    }
  }

  const labelRows: SettlementLiteRow[] = [];
  for (let from = 0; from < 20000; from += 1000) {
    const { data, error } = await supabase
      .from("temu_settlement_transactions")
      .select("temu_order_id, transaction_type, linked_by, total, external_id")
      .in("transaction_type", [
        "Shipping label purchase",
        "Shipping label purchase adjustment",
      ])
      .eq("linked_by", "csv_order_id")
      .range(from, from + 999);
    if (error) throw new Error(error.message);
    const page = (data ?? []) as SettlementLiteRow[];
    labelRows.push(...page);
    if (page.length < 1000) break;
  }

  return { payments, refunds, labels: indexTemuLabelSignedTotals(labelRows) };
}

export function applyTemuProfitInputs(
  order: StoredOrder,
  index: TemuSettlementProfitIndex,
): StoredOrder {
  if (getSalesChannel(order.tags) !== "Temu") {
    return order;
  }

  const temuOrderId = order.temuOrderId?.trim() || "";
  const payment = temuOrderId ? index.payments.get(temuOrderId) : undefined;
  const settlementRefund = temuOrderId
    ? (index.refunds.get(temuOrderId) ?? order.temuRefundActual ?? 0)
    : (order.temuRefundActual ?? 0);
  const signedLabels = temuOrderId ? (index.labels.get(temuOrderId) ?? null) : null;
  const paymentExists = payment != null;
  const settledAt = order.temuSettledAt ?? null;
  const payout =
    payment != null
      ? payment
      : order.temuPayoutActual != null
        ? order.temuPayoutActual
        : null;

  const next: StoredOrder = {
    ...order,
    temuPayoutActual: payout,
    temuSettledAt: settledAt,
    temuRefundActual: order.temuRefundActual ?? (settlementRefund || null),
    temuSettlementPaymentExists: paymentExists,
    temuSettlementRefund: settlementRefund,
    temuLabelSignedTotals: signedLabels,
  };

  const postage = resolveTemuProfitPostage(next);
  return {
    ...next,
    temuPostageGross: postage.postageGross,
    temuPostageSource: postage.source,
    temuPostageReason: postage.reason,
    temuPostageUnclassified: postage.unclassified,
  };
}

export async function attachTemuProfitInputs(
  orders: StoredOrder[],
): Promise<StoredOrder[]> {
  const temuOrders = orders.filter(
    (order) =>
      getSalesChannel(order.tags) === "Temu" && isTemuProfitFixOrder(order),
  );
  if (!temuOrders.length) {
    return orders.map((order) => {
      if (getSalesChannel(order.tags) !== "Temu") return order;
      const postage = resolveTemuProfitPostage(order);
      return {
        ...order,
        temuPostageGross: postage.postageGross,
        temuPostageSource: postage.source,
        temuPostageReason: postage.reason,
        temuPostageUnclassified: postage.unclassified,
      };
    });
  }

  const index = await loadTemuSettlementProfitIndex(
    temuOrders
      .map((order) => order.temuOrderId?.trim() ?? "")
      .filter(Boolean),
  );

  return orders.map((order) => {
    if (getSalesChannel(order.tags) !== "Temu") return order;
    if (!isTemuProfitFixOrder(order)) {
      const postage = resolveTemuProfitPostage(order);
      return {
        ...order,
        temuPostageGross: postage.postageGross,
        temuPostageSource: postage.source,
        temuPostageReason: postage.reason,
        temuPostageUnclassified: postage.unclassified,
      };
    }
    return applyTemuProfitInputs(order, index);
  });
}

export async function attachTemuProfitInputsToOrder(
  order: StoredOrder,
): Promise<StoredOrder> {
  const [attached] = await attachTemuProfitInputs([order]);
  return attached ?? order;
}
