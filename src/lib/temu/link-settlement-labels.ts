import { createSupabaseAdmin } from "@/lib/supabase/client";
import { refreshTemuOrderFinancials } from "@/lib/temu/refresh-order-financials";

type LabelRow = {
  id: number;
  transaction_type: string;
  temu_order_id: string | null;
  linked_by: string | null;
  external_id: string;
};

type OrderRow = {
  shopify_id: number;
  temu_order_id: string | null;
};

export async function linkTemuSettlementLabels(): Promise<{
  linkedPurchases: number;
  linkedAdjustments: number;
  unmatchedPurchases: number;
}> {
  const supabase = createSupabaseAdmin();
  const labels: LabelRow[] = [];
  for (let from = 0; from < 5000; from += 1000) {
    const { data, error } = await supabase
      .from("temu_settlement_transactions")
      .select("id, transaction_type, temu_order_id, linked_by, external_id")
      .in("transaction_type", [
        "Shipping label purchase",
        "Shipping label purchase adjustment",
      ])
      .range(from, from + 999);
    if (error) throw new Error(error.message);
    const page = (data ?? []) as LabelRow[];
    labels.push(...page);
    if (page.length < 1000) break;
  }

  const orders: OrderRow[] = [];
  for (let from = 0; from < 5000; from += 1000) {
    const { data, error } = await supabase
      .from("orders")
      .select("shopify_id, temu_order_id")
      .not("temu_order_id", "is", null)
      .range(from, from + 999);
    if (error) throw new Error(error.message);
    const page = (data ?? []) as OrderRow[];
    orders.push(...page);
    if (page.length < 1000) break;
  }
  const orderById = new Map(
    orders
      .map((row) => [row.temu_order_id?.trim() ?? "", row] as const)
      .filter(([id]) => Boolean(id)),
  );

  let linkedPurchases = 0;
  let linkedAdjustments = 0;
  let unmatchedPurchases = 0;

  for (const row of labels) {
    if (row.linked_by === "superseded_transactions_csv_label") continue;
    if (row.external_id.startsWith("DO")) continue;
    const temuOrderId = row.temu_order_id?.trim() ?? "";
    if (!temuOrderId) {
      if (row.transaction_type === "Shipping label purchase") {
        unmatchedPurchases += 1;
      }
      continue;
    }
    const order = orderById.get(temuOrderId);
    if (row.linked_by !== "csv_order_id" || (order && row.temu_order_id)) {
      const { error } = await supabase
        .from("temu_settlement_transactions")
        .update({
          temu_order_id: temuOrderId,
          shopify_id: order?.shopify_id ?? null,
          linked_by: "csv_order_id",
        })
        .eq("id", row.id);
      if (error) throw new Error(error.message);
    }
    if (row.transaction_type === "Shipping label purchase") linkedPurchases += 1;
    else linkedAdjustments += 1;
  }

  await refreshTemuOrderFinancials();

  return {
    linkedPurchases,
    linkedAdjustments,
    unmatchedPurchases,
  };
}
