import { roundMoney } from "@/lib/quickbooks/money";
import { createSupabaseAdmin } from "@/lib/supabase/client";
import { postageByOrderFromReportLabels } from "@/lib/temu/label-postage";
import { refreshTemuOrderFinancials } from "@/lib/temu/refresh-order-financials";
import {
  aggregateTemuReportsPayments,
  isTemuLabelTransaction,
  parseTemuReportsCsv,
  type TemuReportsPaymentAggregate,
} from "@/lib/temu/settlement-report-csv";

type PaymentRow = {
  id: number;
  temu_order_id: string | null;
  shopify_id: number | null;
  buyer_gross: number | string | null;
  platform_discount: number | string | null;
  seller_discount: number | string | null;
  service_fee: number | string | null;
  platform_incentive: number | string | null;
  retail_price: number | string | null;
  shipping: number | string | null;
  platform_incentive_shipping: number | string | null;
  product_tax: number | string | null;
  platform_incentive_tax: number | string | null;
  shipping_tax: number | string | null;
  settlement_tax: number | string | null;
  total: number | string | null;
};

type OrderMatch = {
  shopify_id: number;
  order_number: string;
  temu_order_id: string | null;
};

export type SettlementDiff = {
  orderNumber: string | null;
  temuOrderId: string;
  before: Record<string, number | null>;
  after: Record<string, number | null>;
};

function money(value: number | string | null | undefined): number | null {
  if (value == null || value === "") return null;
  const amount = Number(value);
  return Number.isFinite(amount) ? roundMoney(amount) : null;
}

function snapshot(row: PaymentRow | TemuReportsPaymentAggregate): Record<string, number | null> {
  if ("temuOrderId" in row) {
    return {
      buyer_gross: row.buyer_gross,
      platform_discount: row.platform_discount,
      seller_discount: row.seller_discount,
      service_fee: row.service_fee,
      platform_incentive: row.platform_incentive,
      retail_price: row.retail_price,
      shipping: row.shipping,
      platform_incentive_shipping: row.platform_incentive_shipping,
      product_tax: row.product_tax,
      platform_incentive_tax: row.platform_incentive_tax,
      shipping_tax: row.shipping_tax,
      settlement_tax: row.settlement_tax,
      payout: row.payout,
    };
  }
  return {
    buyer_gross: money(row.buyer_gross),
    platform_discount: money(row.platform_discount),
    seller_discount: money(row.seller_discount),
    service_fee: money(row.service_fee),
    platform_incentive: money(row.platform_incentive),
    retail_price: money(row.retail_price),
    shipping: money(row.shipping),
    platform_incentive_shipping: money(row.platform_incentive_shipping),
    product_tax: money(row.product_tax),
    platform_incentive_tax: money(row.platform_incentive_tax),
    shipping_tax: money(row.shipping_tax),
    settlement_tax: money(row.settlement_tax),
    payout: money(row.total),
  };
}

function changed(
  before: Record<string, number | null>,
  after: Record<string, number | null>,
): boolean {
  return Object.keys(after).some(
    (key) => roundMoney(before[key] ?? 0) !== roundMoney(after[key] ?? 0),
  );
}

async function loadOrders(): Promise<Map<string, OrderMatch>> {
  const supabase = createSupabaseAdmin();
  const map = new Map<string, OrderMatch>();
  for (let from = 0; from < 10000; from += 1000) {
    const { data, error } = await supabase
      .from("orders")
      .select("shopify_id, order_number, temu_order_id")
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

async function loadPayments(): Promise<PaymentRow[]> {
  const supabase = createSupabaseAdmin();
  const rows: PaymentRow[] = [];
  for (let from = 0; from < 5000; from += 1000) {
    const { data, error } = await supabase
      .from("temu_settlement_transactions")
      .select(
        "id, temu_order_id, shopify_id, buyer_gross, platform_discount, seller_discount, service_fee, platform_incentive, retail_price, shipping, platform_incentive_shipping, product_tax, platform_incentive_tax, shipping_tax, settlement_tax, total",
      )
      .eq("transaction_type", "Order Payment")
      .range(from, from + 999);
    if (error) throw new Error(error.message);
    const page = (data ?? []) as PaymentRow[];
    rows.push(...page);
    if (page.length < 1000) break;
  }
  return rows;
}

export async function loadTemuSettlementReport(options: {
  csvText: string;
  sourceFile: string;
}): Promise<{
  paymentOrders: number;
  paymentsUpdated: number;
  labelsUpserted: number;
  labelsLinked: number;
  supersededTransactionLabels: number;
  diffs: SettlementDiff[];
  discountOrders: number;
  discountSum: number;
  thirdPartyCandidates: number;
}> {
  const rows = parseTemuReportsCsv(options.csvText);
  const payments = aggregateTemuReportsPayments(rows);
  const labels = postageByOrderFromReportLabels(rows);
  const orders = await loadOrders();
  const existing = await loadPayments();
  const supabase = createSupabaseAdmin();
  const diffs: SettlementDiff[] = [];
  let paymentsUpdated = 0;

  for (const payment of existing) {
    const temuOrderId = payment.temu_order_id?.trim();
    if (!temuOrderId) continue;
    const csv = payments.get(temuOrderId);
    if (!csv) continue;
    const before = snapshot(payment);
    const after = snapshot(csv);
    if (changed(before, after)) {
      diffs.push({
        orderNumber: orders.get(temuOrderId)?.order_number ?? null,
        temuOrderId,
        before,
        after,
      });
    }
    const { error } = await supabase
      .from("temu_settlement_transactions")
      .update({
        retail_price: csv.retail_price,
        platform_discount: csv.platform_discount,
        seller_discount: csv.seller_discount,
        service_fee: csv.service_fee,
        platform_incentive: csv.platform_incentive,
        shipping: csv.shipping,
        platform_incentive_shipping: csv.platform_incentive_shipping,
        product_tax: csv.product_tax,
        platform_incentive_tax: csv.platform_incentive_tax,
        shipping_tax: csv.shipping_tax,
        buyer_gross: csv.buyer_gross,
        settlement_tax: csv.settlement_tax,
      })
      .eq("id", payment.id);
    if (error) throw new Error(error.message);
    paymentsUpdated += 1;

    const order = orders.get(temuOrderId);
    if (order) {
      const { error: feeError } = await supabase
        .from("orders")
        .update({
          temu_fees_actual: Math.abs(csv.service_fee),
        })
        .eq("shopify_id", order.shopify_id)
        .eq("temu_order_id", temuOrderId);
      if (feeError) throw new Error(feeError.message);
    }
  }

  const { data: superseded, error: unlinkError } = await supabase
    .from("temu_settlement_transactions")
    .update({
      temu_order_id: null,
      shopify_id: null,
      linked_by: "superseded_transactions_csv_label",
    })
    .in("transaction_type", [
      "Shipping label purchase",
      "Shipping label purchase adjustment",
    ])
    .like("external_id", "DO%")
    .select("id");
  if (unlinkError) throw new Error(unlinkError.message);

  const labelPayload = [];
  for (const row of rows.filter((item) => isTemuLabelTransaction(item.transactionType))) {
    const linked = labels;
    const orderIds = row.orderId
      .split(",")
      .map((value) => value.trim())
      .filter((value) => /^PO-/i.test(value));
    if (orderIds.length <= 1) {
      const temuOrderId = orderIds[0] ?? null;
      const match = temuOrderId ? orders.get(temuOrderId) : undefined;
      labelPayload.push({
        txn_date: row.txnDate,
        transaction_type: row.transactionType,
        external_id: row.relatedId,
        product_details: row.sku || null,
        product_charges: 0,
        other_amount: row.others,
        total: row.total,
        currency: row.currency,
        temu_order_id: temuOrderId,
        shopify_id: match?.shopify_id ?? null,
        linked_by: temuOrderId ? "csv_order_id" : "unlinked_label_or_reserve",
        source_file: options.sourceFile,
      });
      continue;
    }
    const linkedRows = [...linked.values()];
    void linkedRows;
    const pence = Math.round(row.total * 100);
    const base = Math.trunc(pence / orderIds.length);
    let remainder = pence - base * orderIds.length;
    for (const temuOrderId of orderIds) {
      const extra = remainder === 0 ? 0 : remainder > 0 ? 1 : -1;
      remainder -= extra;
      const match = orders.get(temuOrderId);
      labelPayload.push({
        txn_date: row.txnDate,
        transaction_type: row.transactionType,
        external_id: `${row.relatedId}:${temuOrderId}`,
        product_details: row.sku || null,
        product_charges: 0,
        other_amount: row.others,
        total: roundMoney((base + extra) / 100),
        currency: row.currency,
        temu_order_id: temuOrderId,
        shopify_id: match?.shopify_id ?? null,
        linked_by: "csv_order_id",
        source_file: options.sourceFile,
      });
    }
  }

  let labelsUpserted = 0;
  for (let i = 0; i < labelPayload.length; i += 200) {
    const chunk = labelPayload.slice(i, i + 200);
    const { error, data } = await supabase
      .from("temu_settlement_transactions")
      .upsert(chunk, {
        onConflict: "transaction_type,external_id,txn_date,total",
      })
      .select("id");
    if (error) throw new Error(error.message);
    labelsUpserted += data?.length ?? chunk.length;
  }

  await refreshTemuOrderFinancials({
    temuOrderIds: [
      ...payments.keys(),
      ...labels.keys(),
    ],
  });

  const discountOrders = [...payments.values()].filter(
    (row) => row.platform_discount !== 0,
  ).length;
  const discountSum = roundMoney(
    [...payments.values()].reduce((sum, row) => sum + row.platform_discount, 0),
  );

  return {
    paymentOrders: payments.size,
    paymentsUpdated,
    labelsUpserted,
    labelsLinked: labelPayload.filter((row) => row.temu_order_id).length,
    supersededTransactionLabels: superseded?.length ?? 0,
    diffs,
    discountOrders,
    discountSum,
    thirdPartyCandidates: [...payments.keys()].filter((id) => !labels.has(id))
      .length,
  };
}
