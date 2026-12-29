import { createSupabaseAdmin } from "@/lib/supabase/client";
import type { Database } from "@/lib/supabase/database.types";
import {
  parseTemuSettlementCsv,
  parseTemuUnsettledCsv,
  summarizeTemuSettlementRows,
  type TemuSettlementCsvRow,
} from "@/lib/temu/settlement-csv";
import { roundTemuMoney } from "@/lib/temu/money";
import { refreshTouchedTemuOrdersByShopifyId } from "@/lib/temu/refresh-order-financials";

type OrderMatch = {
  shopify_id: number;
  temu_order_id: string | null;
  revenue: number;
  refund_amount: number;
  temu_refund_original: number | null;
  temu_revenue_original: number | null;
};

export type TemuSettlementImportResult = {
  rowsParsed: number;
  rowsUpserted: number;
  paymentsMatched: number;
  refundsMatched: number;
  unmatchedPayments: string[];
  unmatchedRefunds: string[];
  labelsLinked: number;
  labelsUnlinked: number;
  totals: Record<string, { count: number; total: number }>;
  unsettledCount: number;
};

function isParentOrderId(value: string): boolean {
  return /^PO-/i.test(value);
}

async function loadTemuOrders(): Promise<Map<string, OrderMatch>> {
  const supabase = createSupabaseAdmin();
  const map = new Map<string, OrderMatch>();
  for (let from = 0; from < 10000; from += 1000) {
    const { data, error } = await supabase
      .from("orders")
      .select(
        "shopify_id, temu_order_id, revenue, refund_amount, temu_refund_original, temu_revenue_original",
      )
      .not("temu_order_id", "is", null)
      .range(from, from + 999);
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as OrderMatch[];
    for (const row of rows) {
      const id = row.temu_order_id?.trim();
      if (id) map.set(id, row);
    }
    if (rows.length < 1000) break;
  }
  return map;
}

export async function importTemuSettlementCsv(options: {
  csvText: string;
  sourceFile: string;
  unsettledCsvText?: string;
}): Promise<TemuSettlementImportResult> {
  const rows = parseTemuSettlementCsv(options.csvText);
  const unsettled = options.unsettledCsvText
    ? parseTemuUnsettledCsv(options.unsettledCsvText)
    : [];
  const orders = await loadTemuOrders();
  const supabase = createSupabaseAdmin();

  const payload = rows.map((row) => {
    const temuOrderId = isParentOrderId(row.externalId) ? row.externalId : null;
    const match = temuOrderId ? orders.get(temuOrderId) : undefined;
    return {
      txn_date: row.txnDate,
      transaction_type: row.transactionType,
      external_id: row.externalId,
      product_details: row.productDetails || null,
      product_charges: row.productCharges,
      other_amount: row.otherAmount,
      total: row.total,
      currency: row.currency,
      temu_order_id: temuOrderId,
      shopify_id: match?.shopify_id ?? null,
      linked_by: match
        ? "temu_order_id"
        : temuOrderId
          ? "unmatched_order_id"
          : "unlinked_label_or_reserve",
      source_file: options.sourceFile,
    };
  });

  let upserted = 0;
  for (let i = 0; i < payload.length; i += 200) {
    const chunk = payload.slice(i, i + 200);
    const { error, data } = await supabase
      .from("temu_settlement_transactions")
      .upsert(chunk, {
        onConflict: "transaction_type,external_id,txn_date,total",
      })
      .select("id");
    if (error) throw new Error(error.message);
    upserted += data?.length ?? chunk.length;
  }

  const unmatchedPayments: string[] = [];
  const unmatchedRefunds: string[] = [];
  const touchedShopifyIds: number[] = [];
  let paymentsMatched = 0;
  let refundsMatched = 0;

  const payments = rows.filter((row) => row.transactionType === "Order Payment");
  const refunds = rows.filter((row) => row.transactionType === "Refund");

  for (const payment of payments) {
    const match = orders.get(payment.externalId);
    if (!match) {
      unmatchedPayments.push(payment.externalId);
      continue;
    }
    paymentsMatched += 1;
    touchedShopifyIds.push(match.shopify_id);
    const patch: Database["public"]["Tables"]["orders"]["Update"] = {
      temu_payout_actual: payment.total,
      temu_settled_at: `${payment.txnDate}T00:00:00.000Z`,
    };
    const { error } = await supabase
      .from("orders")
      .update(patch)
      .eq("shopify_id", match.shopify_id)
      .eq("temu_order_id", payment.externalId);
    if (error) throw new Error(error.message);
  }

  for (const refund of refunds) {
    const match = orders.get(refund.externalId);
    if (!match) {
      unmatchedRefunds.push(refund.externalId);
      continue;
    }
    refundsMatched += 1;
    touchedShopifyIds.push(match.shopify_id);
    const patch: Database["public"]["Tables"]["orders"]["Update"] = {
      temu_refund_actual: roundTemuMoney(Math.abs(refund.total)),
    };
    if (match.temu_refund_original == null) {
      patch.temu_refund_original = match.refund_amount;
    }
    const { error } = await supabase
      .from("orders")
      .update(patch)
      .eq("shopify_id", match.shopify_id)
      .eq("temu_order_id", refund.externalId);
    if (error) throw new Error(error.message);
  }

  const labels = rows.filter((row) =>
    /shipping label/i.test(row.transactionType),
  );

  await refreshTouchedTemuOrdersByShopifyId(touchedShopifyIds);

  return {
    rowsParsed: rows.length,
    rowsUpserted: upserted,
    paymentsMatched,
    refundsMatched,
    unmatchedPayments,
    unmatchedRefunds,
    labelsLinked: labels.filter((row) => orders.has(row.externalId)).length,
    labelsUnlinked: labels.filter((row) => !orders.has(row.externalId)).length,
    totals: summarizeTemuSettlementRows(rows),
    unsettledCount: unsettled.length,
  };
}

export function settlementRowsFromText(text: string): TemuSettlementCsvRow[] {
  return parseTemuSettlementCsv(text);
}
