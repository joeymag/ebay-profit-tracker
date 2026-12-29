import type { ImportChannel } from "@/lib/quickbooks/accounts";
import type { UnidentifiedOrder } from "@/lib/quickbooks/import-types";
import { asMoney, moneyOrZero, roundMoney } from "@/lib/quickbooks/money";
import {
  TEMU_THIRD_PARTY_LABEL_GROSS,
  type SourceOrder,
} from "@/lib/quickbooks/order-mapper";
import {
  temuGrossFromSettlementColumns,
  temuServiceFeeFromSettlement,
} from "@/lib/temu/settlement-amounts";
import { postageGrossFromSignedLabelTotals } from "@/lib/temu/label-postage";
import { temuManualPostageOverride } from "@/lib/temu/manual-postage-overrides";
import { createSupabaseAdmin } from "@/lib/supabase/client";

const ORDER_COLUMNS =
  "shopify_id, order_number, created_at, cancelled_at, financial_status, ebay_order_id, amazon_order_id, temu_order_id, currency, revenue, refund_amount, subtotal, tax, shipping_charged, shipping_label_cost, ebay_fees_actual, ebay_ads_fee_actual, amazon_fees_actual, amazon_ads_fee_actual, amazon_label_status, amazon_fba, amazon_postage_source, temu_fees_actual, temu_adjustment_actual, temu_payout_actual, temu_retail_gross, temu_settled_at, tags";

type OrderRow = {
  shopify_id: number;
  order_number: string;
  created_at: string;
  cancelled_at: string | null;
  financial_status: string;
  ebay_order_id: string | null;
  amazon_order_id: string | null;
  temu_order_id: string | null;
  currency: string;
  revenue: number | string;
  refund_amount: number | string | null;
  subtotal: number | string;
  tax: number | string;
  shipping_charged: number | string;
  shipping_label_cost: number | string | null;
  ebay_fees_actual: number | string | null;
  ebay_ads_fee_actual: number | string | null;
  amazon_fees_actual: number | string | null;
  amazon_ads_fee_actual: number | string | null;
  amazon_label_status?: string | null;
  amazon_fba?: boolean | null;
  amazon_postage_source?: string | null;
  temu_fees_actual: number | string | null;
  temu_adjustment_actual: number | string | null;
  temu_payout_actual: number | string | null;
  temu_retail_gross: number | string | null;
  temu_settled_at: string | null;
  tags: string | null;
};

function toSourceOrder(row: OrderRow): SourceOrder {
  return {
    shopifyId: row.shopify_id,
    orderNumber: row.order_number,
    createdAt: row.created_at,
    cancelledAt: row.cancelled_at,
    financialStatus: row.financial_status,
    ebayOrderId: row.ebay_order_id,
    amazonOrderId: row.amazon_order_id,
    temuOrderId: row.temu_order_id,
    currency: row.currency,
    revenue: moneyOrZero(row.revenue),
    refundAmount: asMoney(row.refund_amount) ?? 0,
    subtotal: moneyOrZero(row.subtotal),
    tax: moneyOrZero(row.tax),
    shippingCharged: moneyOrZero(row.shipping_charged),
    shippingLabelCost: asMoney(row.shipping_label_cost),
    ebayFeesActual: asMoney(row.ebay_fees_actual),
    ebayAdsFeeActual: asMoney(row.ebay_ads_fee_actual),
    amazonFeesActual: asMoney(row.amazon_fees_actual),
    amazonAdsFeeActual: asMoney(row.amazon_ads_fee_actual),
    amazonLabelStatus:
      row.amazon_label_status === "deferred" ||
      row.amazon_label_status === "released"
        ? row.amazon_label_status
        : null,
    amazonFba: row.amazon_fba ?? null,
    amazonPostageSource: row.amazon_postage_source ?? null,
    temuFeesActual: asMoney(row.temu_fees_actual),
    temuAdjustmentActual: asMoney(row.temu_adjustment_actual),
    temuPayoutActual: asMoney(row.temu_payout_actual),
    temuRetailGross: asMoney(row.temu_retail_gross),
    temuSettledAt: row.temu_settled_at,
  };
}

type SettlementAmountRow = {
  temu_order_id: string | null;
  transaction_type: string;
  linked_by: string | null;
  total: number | string;
  buyer_gross: number | string | null;
  service_fee: number | string | null;
  settlement_tax: number | string | null;
  platform_discount: number | string | null;
  retail_price: number | string | null;
  seller_discount: number | string | null;
  platform_incentive: number | string | null;
  shipping: number | string | null;
  platform_incentive_shipping: number | string | null;
  product_tax: number | string | null;
  platform_incentive_tax: number | string | null;
  shipping_tax: number | string | null;
};

async function attachTemuSettlementAmounts(
  orders: SourceOrder[],
): Promise<SourceOrder[]> {
  const ids = orders
    .map((order) => order.temuOrderId?.trim())
    .filter((value): value is string => Boolean(value));
  if (ids.length === 0) return orders;

  const supabase = createSupabaseAdmin();
  const payments = new Map<string, SettlementAmountRow>();
  const refunds = new Map<string, SettlementAmountRow[]>();
  const labels = new Map<string, number[]>();

  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200);
    const { data, error } = await supabase
      .from("temu_settlement_transactions")
      .select(
        "temu_order_id, transaction_type, linked_by, total, buyer_gross, service_fee, settlement_tax, platform_discount, retail_price, seller_discount, platform_incentive, shipping, platform_incentive_shipping, product_tax, platform_incentive_tax, shipping_tax",
      )
      .in("temu_order_id", chunk);
    if (error) throw new Error(error.message);
    for (const row of (data ?? []) as SettlementAmountRow[]) {
      const temuOrderId = row.temu_order_id?.trim();
      if (!temuOrderId) continue;
      if (row.transaction_type === "Order Payment") {
        payments.set(temuOrderId, row);
      }
      if (row.transaction_type === "Refund") {
        const current = refunds.get(temuOrderId) ?? [];
        current.push(row);
        refunds.set(temuOrderId, current);
      }
      if (
        (row.transaction_type === "Shipping label purchase" ||
          row.transaction_type === "Shipping label purchase adjustment") &&
        row.linked_by === "csv_order_id"
      ) {
        const current = labels.get(temuOrderId) ?? [];
        current.push(moneyOrZero(row.total));
        labels.set(temuOrderId, current);
      }
    }
  }

  return orders.map((order) => {
    const temuOrderId = order.temuOrderId?.trim();
    if (!temuOrderId) return order;
    const payment = payments.get(temuOrderId);
    const columnGross = payment
      ? temuGrossFromSettlementColumns({
          retail_price: asMoney(payment.retail_price),
          platform_discount: asMoney(payment.platform_discount),
          seller_discount: asMoney(payment.seller_discount),
          platform_incentive: asMoney(payment.platform_incentive),
          shipping: asMoney(payment.shipping),
          platform_incentive_shipping: asMoney(payment.platform_incentive_shipping),
          product_tax: asMoney(payment.product_tax),
          platform_incentive_tax: asMoney(payment.platform_incentive_tax),
          shipping_tax: asMoney(payment.shipping_tax),
        })
      : null;
    const settlementTax =
      payment == null
        ? null
        : roundMoney(
            (asMoney(payment.product_tax) ?? 0) +
              (asMoney(payment.platform_incentive_tax) ?? 0) +
              (asMoney(payment.shipping_tax) ?? 0),
          );
    const signedLabels = labels.get(temuOrderId);
    const labelPostage = signedLabels
      ? postageGrossFromSignedLabelTotals(signedLabels)
      : null;
    const manualOverride = labelPostage
      ? null
      : temuManualPostageOverride(temuOrderId);
    const useThirdParty =
      !labelPostage &&
      !manualOverride &&
      Boolean(order.temuSettledAt) &&
      Boolean(payment);
    const refundRows = refunds.get(temuOrderId) ?? [];
    const refundRetail = refundRows.reduce(
      (sum, row) => roundMoney(sum + (asMoney(row.retail_price) ?? 0)),
      0,
    );
    const refundShipping = refundRows.reduce(
      (sum, row) => roundMoney(sum + (asMoney(row.shipping) ?? 0)),
      0,
    );
    const refundProductTax = refundRows.reduce(
      (sum, row) => roundMoney(sum + (asMoney(row.product_tax) ?? 0)),
      0,
    );
    const refundShippingTax = refundRows.reduce(
      (sum, row) => roundMoney(sum + (asMoney(row.shipping_tax) ?? 0)),
      0,
    );
    const refundIncentive = refundRows.reduce(
      (sum, row) => roundMoney(sum + (asMoney(row.platform_incentive) ?? 0)),
      0,
    );
    const refundDiscount = refundRows.reduce(
      (sum, row) => roundMoney(sum + (asMoney(row.platform_discount) ?? 0)),
      0,
    );
    const refundSellerDiscount = refundRows.reduce(
      (sum, row) => roundMoney(sum + (asMoney(row.seller_discount) ?? 0)),
      0,
    );
    const refundIncentiveTax = refundRows.reduce(
      (sum, row) => roundMoney(sum + (asMoney(row.platform_incentive_tax) ?? 0)),
      0,
    );
    const refundIncentiveShipping = refundRows.reduce(
      (sum, row) =>
        roundMoney(sum + (asMoney(row.platform_incentive_shipping) ?? 0)),
      0,
    );
    const refundFee = refundRows.reduce(
      (sum, row) => roundMoney(sum + (asMoney(row.service_fee) ?? 0)),
      0,
    );
    const refundPayout = refundRows.reduce(
      (sum, row) => roundMoney(sum + moneyOrZero(row.total)),
      0,
    );
    const refundGrossFromColumns =
      refundRows.length === 0
        ? 0
        : temuGrossFromSettlementColumns({
            retail_price: refundRetail,
            platform_discount: refundDiscount,
            seller_discount: refundSellerDiscount,
            platform_incentive: refundIncentive,
            shipping: refundShipping,
            platform_incentive_shipping: refundIncentiveShipping,
            product_tax: refundProductTax,
            platform_incentive_tax: refundIncentiveTax,
            shipping_tax: refundShippingTax,
          });
    const refundTax =
      refundRows.length === 0
        ? null
        : roundMoney(refundProductTax + refundIncentiveTax + refundShippingTax);
    return {
      ...order,
      temuBuyerGross: columnGross && columnGross !== 0 ? columnGross : asMoney(payment?.buyer_gross),
      temuServiceFee: temuServiceFeeFromSettlement(asMoney(payment?.service_fee)),
      temuSettlementTax: settlementTax ?? asMoney(payment?.settlement_tax),
      temuPlatformDiscount: asMoney(payment?.platform_discount),
      temuLabelGross: labelPostage
        ? labelPostage.postageGross
        : manualOverride
          ? manualOverride.postageGross
          : useThirdParty
            ? TEMU_THIRD_PARTY_LABEL_GROSS
            : null,
      temuPostageSource: labelPostage
        ? "temu_label"
        : manualOverride
          ? manualOverride.source
          : useThirdParty
            ? "third_party_flat"
            : null,
      temuLabelRefund: labelPostage?.hasLabelRefund ?? false,
      temuRefundGross: refundRows.length ? Math.abs(refundGrossFromColumns) : null,
      temuRefundFee: refundRows.length ? Math.abs(refundFee) : null,
      temuRefundTax: refundTax == null ? null : Math.abs(refundTax),
      temuRefundPayout: refundRows.length ? Math.abs(refundPayout) : null,
      temuRefundRetail: refundRows.length ? Math.abs(refundRetail) : null,
      temuRefundShipping: refundRows.length ? Math.abs(refundShipping) : null,
      temuRefundProductTax: refundRows.length ? Math.abs(refundProductTax) : null,
      temuRefundShippingTax: refundRows.length ? Math.abs(refundShippingTax) : null,
    };
  });
}

function channelColumn(channel: ImportChannel): "ebay_order_id" | "amazon_order_id" | "temu_order_id" {
  if (channel === "ebay") return "ebay_order_id";
  if (channel === "amazon") return "amazon_order_id";
  return "temu_order_id";
}

export async function loadChannelOrders(options: {
  channel: ImportChannel;
  limit?: number;
  marketplaceOrderIds?: string[];
  createdFrom?: string;
  createdTo?: string;
}): Promise<SourceOrder[]> {
  const supabase = createSupabaseAdmin();
  const column = channelColumn(options.channel);
  const pageSize = 1000;
  const rows: OrderRow[] = [];
  const hardLimit = options.limit ?? 10000;

  for (let from = 0; from < hardLimit; from += pageSize) {
    const to = Math.min(from + pageSize, hardLimit) - 1;
    let query = supabase
      .from("orders")
      .select(ORDER_COLUMNS as "*")
      .not(column, "is", null)
      .neq(column, "")
      .order("created_at", { ascending: false })
      .range(from, to);

    if (options.marketplaceOrderIds?.length) {
      query = query.in(column, options.marketplaceOrderIds);
    }
    if (options.createdFrom) {
      query = query.gte("created_at", options.createdFrom);
    }
    if (options.createdTo) {
      query = query.lt("created_at", options.createdTo);
    }

    const { data, error } = await query;
    if (error) throw new Error(error.message);
    const page = (data ?? []) as unknown as OrderRow[];
    rows.push(...page);
    if (page.length < to - from + 1) break;
    if (options.limit != null && rows.length >= options.limit) break;
  }

  const mapped = rows.slice(0, hardLimit).map(toSourceOrder);
  if (options.channel === "temu") {
    return attachTemuSettlementAmounts(mapped);
  }
  return mapped;
}

export async function loadUnidentifiedOrders(): Promise<UnidentifiedOrder[]> {
  const supabase = createSupabaseAdmin();
  const pageSize = 1000;
  const rows: UnidentifiedOrder[] = [];

  for (let from = 0; from < 10000; from += pageSize) {
    const { data, error } = await supabase
      .from("orders")
      .select(ORDER_COLUMNS as "*")
      .order("created_at", { ascending: false })
      .range(from, from + pageSize - 1);

    if (error) throw new Error(error.message);
    const page = (data ?? []) as unknown as OrderRow[];
    for (const row of page) {
      const hasChannelId =
        Boolean(row.ebay_order_id?.trim()) ||
        Boolean(row.amazon_order_id?.trim()) ||
        Boolean(row.temu_order_id?.trim());
      if (hasChannelId) continue;
      rows.push({
        shopifyId: row.shopify_id,
        orderNumber: row.order_number,
        createdAt: row.created_at,
        tags: row.tags,
        revenue: moneyOrZero(row.revenue),
        currency: row.currency,
        financialStatus: row.financial_status,
      });
    }
    if (page.length < pageSize) break;
  }

  return rows;
}
