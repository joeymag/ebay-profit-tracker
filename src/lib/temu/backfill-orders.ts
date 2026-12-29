import { applyProductCostsToOrders } from "@/lib/orders/apply-product-costs";
import { withComputedFinancials } from "@/lib/orders/financials";
import type { StoredLineItem, StoredOrder } from "@/lib/orders/types";
import { shopifyAdminFetch } from "@/lib/shopify/client";
import {
  parseTemuOrderIdFromNoteAttributes,
  parseTemuOrderIdFromTags,
} from "@/lib/shopify/temu-note-attributes";
import { createSupabaseAdmin } from "@/lib/supabase/client";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import { TemuApiError, temuCallFlat, temuCallValues } from "@/lib/temu/client";
import type { TemuCredentials } from "@/lib/temu/config";
import { fetchTemuShipmentTracking } from "@/lib/temu/shipment-tracking";
import { getStoredTemuCredentials } from "@/lib/temu/token-store";

const START_ISO = "2026-06-27T00:00:00.000Z";
const SYNTHETIC_ID_BASE = 8_200_000_000_000_000;
const SYNTHETIC_ID_SPAN = 100_000_000_000_000;
const PAGE_SIZE = 100;
const LOOKUP_DELAY_MS = 80;

type TemuMoney = { amount?: number | string; currency?: string };

type TemuListItem = {
  parentOrderMap?: {
    parentOrderSn?: string;
    parentOrderStatus?: number;
    parentOrderTime?: number;
  };
  orderList?: Array<{
    orderSn?: string;
    quantity?: number;
    originalOrderQuantity?: number;
    goodsName?: string;
    originalGoodsName?: string;
    skuId?: number | string;
    productList?: Array<{ extCode?: string }>;
  }>;
};

type TemuAmount = {
  parentOrderMap?: {
    estimatedRevenue?: TemuMoney;
    shippingAmountTotal?: TemuMoney;
    retailPriceTotalTaxExcl?: TemuMoney;
    retailPriceTotalTaxIncl?: TemuMoney;
    taxTotal?: TemuMoney;
    taxTotalAfterDiscount?: TemuMoney;
    refundsTotal?: TemuMoney;
    customerPaid?: TemuMoney;
    basePriceTotal?: TemuMoney;
  };
  orderList?: Array<{
    orderSn?: string;
    quantity?: number;
    unitRetailPriceVatIncl?: TemuMoney;
    unitRetailPriceVatExcl?: TemuMoney;
    retailPriceTotalTaxIncl?: TemuMoney;
    unitBasePrice?: TemuMoney;
  }>;
};

type TemuDetail = {
  parentOrderMap?: {
    parentOrderSn?: string;
    parentOrderStatus?: number;
    parentOrderTime?: number;
    regionName1?: string;
    regionName2?: string;
    regionName3?: string;
  };
  orderList?: TemuListItem["orderList"];
};

type AfterSalesRow = {
  parentOrderSn?: string;
  parentAfterSalesSn?: string;
  parentAfterSalesStatus?: number;
  afterSalesStatusGroup?: number;
  updateAt?: number;
};

type ExistingRow = {
  shopify_id: number;
  order_number: string;
  created_at: string;
  tags: string | null;
  temu_order_id: string | null;
  revenue: number | string;
  shipping_label_cost: number | string | null;
  refund_amount: number | string | null;
  financial_status: string;
  ebay_order_id: string | null;
  amazon_order_id: string | null;
};

export type TemuBackfillReport = {
  columnsAdded: string[];
  ordersBefore: number;
  ordersAfter: number;
  uniqueTemuOrderIds: number;
  duplicateTemuOrderIds: string[];
  dateRangeMin: string | null;
  dateRangeMax: string | null;
  ordersInserted: number;
  ordersUpdated: number;
  totals: {
    gross: number;
    revenue: number;
    temuFeesActual: number | null;
    shippingLabelCost: number;
    refunds: number;
    refundCount: number;
    delayedFulfilment: number | null;
  };
  ordersMissingFeesCount: number;
  apiLimitations: string[];
  notes: string[];
  errors: string[];
};

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function money(value: number): number {
  return Math.round(value * 100) / 100;
}

function minorToMajor(value: TemuMoney | undefined): number {
  const raw = Number(value?.amount);
  if (!Number.isFinite(raw)) return 0;
  return Number.isInteger(raw) ? raw / 100 : raw;
}

function fail(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function temuShopifyId(temuOrderId: string): number {
  let hash = 2166136261;
  for (let i = 0; i < temuOrderId.length; i += 1) {
    hash ^= temuOrderId.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return SYNTHETIC_ID_BASE + ((hash >>> 0) % SYNTHETIC_ID_SPAN);
}

function uniqueSyntheticId(temuOrderId: string, used: Set<number>): number {
  let candidate = temuShopifyId(temuOrderId);
  while (used.has(candidate)) {
    candidate += 1;
    if (candidate >= SYNTHETIC_ID_BASE + SYNTHETIC_ID_SPAN) {
      candidate = SYNTHETIC_ID_BASE;
    }
  }
  used.add(candidate);
  return candidate;
}

async function loadExistingOrders(): Promise<ExistingRow[]> {
  const supabase = createSupabaseAdmin();
  const rows: ExistingRow[] = [];
  for (let from = 0; from < 50000; from += 1000) {
    const { data, error } = await supabase
      .from("orders")
      .select(
        "shopify_id, order_number, created_at, tags, temu_order_id, revenue, shipping_label_cost, refund_amount, financial_status, ebay_order_id, amazon_order_id",
      )
      .order("shopify_id", { ascending: true })
      .range(from, from + 999);
    if (error) throw new Error(error.message);
    const page = (data ?? []) as ExistingRow[];
    rows.push(...page);
    if (page.length < 1000) break;
  }
  return rows;
}

async function listTemuOrders(
  credentials: TemuCredentials,
  startSec: number,
  endSec: number,
): Promise<TemuListItem[]> {
  const items: TemuListItem[] = [];
  const seen = new Set<string>();
  for (let windowStart = startSec; windowStart <= endSec; windowStart += 7 * 24 * 60 * 60) {
    const windowEnd = Math.min(windowStart + 7 * 24 * 60 * 60 - 1, endSec);
    for (let page = 1; page <= 50; page += 1) {
      const result = await temuCallValues<{
        totalItemNum?: number;
        pageItems?: TemuListItem[];
      }>(credentials, "bg.order.list.v2.get", {
        pageNumber: page,
        pageSize: PAGE_SIZE,
        createAfter: windowStart,
        createBefore: windowEnd,
      });
      const batch = result.pageItems ?? [];
      for (const item of batch) {
        const id = item.parentOrderMap?.parentOrderSn?.trim();
        if (!id || seen.has(id)) continue;
        seen.add(id);
        items.push(item);
      }
      if (batch.length < PAGE_SIZE) break;
    }
  }
  return items;
}

async function loadAmount(
  credentials: TemuCredentials,
  parentOrderSn: string,
): Promise<TemuAmount | null> {
  try {
    return await temuCallFlat<TemuAmount>(credentials, "bg.order.amount.query", {
      parentOrderSn,
    });
  } catch (error) {
    if (error instanceof TemuApiError) return null;
    throw error;
  }
}

async function loadDetail(
  credentials: TemuCredentials,
  parentOrderSn: string,
): Promise<TemuDetail | null> {
  try {
    return await temuCallFlat<TemuDetail>(credentials, "bg.order.detail.v2.get", {
      parentOrderSn,
    });
  } catch (error) {
    if (error instanceof TemuApiError) return null;
    throw error;
  }
}

async function listRefundedAfterSales(
  credentials: TemuCredentials,
  startSec: number,
  endSec: number,
): Promise<AfterSalesRow[]> {
  const rows: AfterSalesRow[] = [];
  for (let page = 1; page <= 20; page += 1) {
    const result = await temuCallValues<{
      total?: number;
      data?: AfterSalesRow[];
    }>(credentials, "bg.aftersales.parentaftersales.list.get", {
      pageNo: page,
      pageSize: 50,
      createAtStart: startSec,
      createAtEnd: endSec,
      afterSalesStatusGroup: 5,
    });
    const batch = result.data ?? [];
    rows.push(...batch);
    if (batch.length < 50) break;
  }
  return rows;
}

async function loadRefundDetail(
  credentials: TemuCredentials,
  row: AfterSalesRow,
): Promise<{ amount: number; refundedAt: string | null } | null> {
  if (!row.parentAfterSalesSn || !row.parentOrderSn) return null;
  const detail = await temuCallValues<{
    refundSummary?: { buyerTotalRefund?: TemuMoney };
    lastUpdateAtMillis?: number;
  }>(credentials, "temu.aftersales.parentaftersales.detail.get", {
    parentAfterSalesSn: row.parentAfterSalesSn,
    parentOrderSn: row.parentOrderSn,
  });
  const amount = money(minorToMajor(detail.refundSummary?.buyerTotalRefund));
  if (amount <= 0) return null;
  const refundedAt =
    detail.lastUpdateAtMillis != null
      ? new Date(detail.lastUpdateAtMillis).toISOString()
      : row.updateAt
        ? new Date(row.updateAt * 1000).toISOString()
        : null;
  return { amount, refundedAt };
}

async function recoverShopifyTemuIds(rows: ExistingRow[]): Promise<number> {
  let recovered = 0;
  const supabase = createSupabaseAdmin();
  for (const row of rows) {
    if (row.temu_order_id?.trim()) continue;
    if (!(row.tags ?? "").toLowerCase().includes("temu")) continue;
    if (row.ebay_order_id || row.amazon_order_id) continue;
    const fromTags = parseTemuOrderIdFromTags(row.tags);
    let temuOrderId = fromTags;
    if (!temuOrderId && row.shopify_id < SYNTHETIC_ID_BASE) {
      try {
        const data = await shopifyAdminFetch<{
          order?: {
            tags?: string;
            note_attributes?: Array<{ name: string; value: string }>;
          };
        }>(`/orders/${row.shopify_id}.json?fields=id,tags,note_attributes`);
        temuOrderId =
          parseTemuOrderIdFromNoteAttributes(data.order?.note_attributes) ??
          parseTemuOrderIdFromTags(data.order?.tags) ??
          null;
        await sleep(250);
      } catch {
        temuOrderId = null;
      }
    }
    if (!temuOrderId) continue;
    const clash = rows.find(
      (other) =>
        other.shopify_id !== row.shopify_id &&
        other.temu_order_id?.trim() === temuOrderId,
    );
    if (clash) continue;
    const { error } = await supabase
      .from("orders")
      .update({ temu_order_id: temuOrderId })
      .eq("shopify_id", row.shopify_id)
      .is("temu_order_id", null)
      .is("ebay_order_id", null)
      .is("amazon_order_id", null);
    if (error) continue;
    row.temu_order_id = temuOrderId;
    recovered += 1;
  }
  return recovered;
}

function lineItemsFrom(
  item: TemuListItem,
  amount: TemuAmount | null,
): StoredLineItem[] {
  const amountBySn = new Map(
    (amount?.orderList ?? []).map((line) => [line.orderSn?.trim() ?? "", line]),
  );
  const lines: StoredLineItem[] = [];
  for (const [index, line] of (item.orderList ?? []).entries()) {
    const quantity =
      (line.quantity ?? 0) > 0 ? (line.quantity ?? 0) : (line.originalOrderQuantity ?? 0);
    if (quantity <= 0) continue;
    const priced = amountBySn.get(line.orderSn?.trim() ?? "");
    const unit =
      minorToMajor(priced?.unitRetailPriceVatIncl) ||
      (quantity > 0 ? minorToMajor(priced?.retailPriceTotalTaxIncl) / quantity : 0) ||
      minorToMajor(priced?.unitBasePrice);
    const extCode = line.productList?.[0]?.extCode?.trim() || null;
    const skuId = line.skuId == null ? null : String(line.skuId);
    lines.push({
      id: index + 1,
      title:
        line.originalGoodsName?.trim() ||
        line.goodsName?.trim() ||
        extCode ||
        skuId ||
        "Temu item",
      quantity,
      sku: extCode || skuId,
      temuSku: extCode || skuId,
      price: money(unit),
      productId: null,
      variantId: null,
      imageUrl: null,
      unitCost: null,
    });
  }
  return lines;
}

function isTemuRow(row: ExistingRow): boolean {
  if (row.ebay_order_id || row.amazon_order_id) return false;
  return Boolean(row.temu_order_id?.trim()) || (row.tags ?? "").toLowerCase().includes("temu");
}

export async function backfillTemuOrders(options?: {
  dryRun?: boolean;
}): Promise<TemuBackfillReport> {
  if (!isSupabaseConfigured()) {
    throw new Error("Supabase is not configured.");
  }
  const credentials = await getStoredTemuCredentials();
  if (!credentials) {
    throw new Error("Temu is not connected.");
  }

  const dryRun = options?.dryRun ?? false;
  const errors: string[] = [];
  const notes: string[] = [];
  const apiLimitations: string[] = [
    "temu.order.amount.v2.query is not applicable to this UK store.",
    "temu.order.amount.v3.query is not authorised on the current access token.",
    "bg.order.amount.query returns order proceeds, tax, shipping charged, and refunds, but no service-fee field.",
    "temu.finance.mall.bill.task.create accepts PAYMENT_REPORT and STATEMENT_REPORT, but Temu OpenAPI file download returns 403 / 40003 / 3000000 BAD_PARAMS even from the whitelisted London proxy. Service fees, shipping-label adjustments, and delayed-fulfilment deductions from the finance CSV therefore could not be read from the API.",
    "Dedicated settlement/statement list APIs such as temu.finance.settlement.list.get do not exist on this store.",
    "temu.pay.tax.invoice.detail.query returned no invoice rows for the sampled order.",
    "The HTTPS Temu proxy hostname is blocked/broken from this workstation (EE sslip.io block and TLS failure). Backfill calls used an SSH tunnel to the London proxy.",
  ];

  const startSec = Math.floor(Date.parse(START_ISO) / 1000);
  const endSec = Math.floor(Date.now() / 1000);

  const existingBefore = await loadExistingOrders();
  const temuBefore = existingBefore.filter(
    (row) => isTemuRow(row) && row.created_at >= START_ISO,
  );
  const ordersBefore = temuBefore.length;

  const recovered = dryRun ? 0 : await recoverShopifyTemuIds(existingBefore);
  if (recovered > 0) {
    notes.push(`Recovered temu_order_id on ${recovered} existing Shopify Temu orders from note attributes or tags.`);
  }

  const apiOrders = await listTemuOrders(credentials, startSec, endSec);
  notes.push(`Temu order list returned ${apiOrders.length} unique parent orders from 2026-06-27 onwards.`);

  const refundRows = await listRefundedAfterSales(credentials, startSec, endSec);
  const refundsByOrder = new Map<string, { amount: number; refundedAt: string | null }>();
  for (const row of refundRows) {
    const orderId = row.parentOrderSn?.trim();
    if (!orderId) continue;
    try {
      await sleep(LOOKUP_DELAY_MS);
      const detail = await loadRefundDetail(credentials, row);
      if (!detail) continue;
      const previous = refundsByOrder.get(orderId);
      refundsByOrder.set(orderId, {
        amount: money((previous?.amount ?? 0) + detail.amount),
        refundedAt: detail.refundedAt ?? previous?.refundedAt ?? null,
      });
    } catch (error) {
      errors.push(`Refund ${orderId}: ${fail(error)}`);
    }
  }
  notes.push(`Temu after-sales API returned ${refundRows.length} refunded cases covering ${refundsByOrder.size} orders.`);

  const existing = dryRun ? existingBefore : await loadExistingOrders();
  const byTemuId = new Map<string, ExistingRow>();
  const usedShopifyIds = new Set<number>();
  const unmatchedShopify: ExistingRow[] = [];
  for (const row of existing) {
    usedShopifyIds.add(row.shopify_id);
    const id = row.temu_order_id?.trim();
    if (id) byTemuId.set(id, row);
    else if (isTemuRow(row) && row.created_at >= START_ISO) unmatchedShopify.push(row);
  }

  const catalogSku = new Map<string, string>();
  try {
    const supabase = createSupabaseAdmin();
    const { data } = await supabase.from("products").select("sku, temu_sku").not("temu_sku", "is", null);
    for (const row of data ?? []) {
      const temu = row.temu_sku?.trim().toLowerCase();
      const sku = row.sku?.trim();
      if (temu && sku) catalogSku.set(temu, sku);
    }
  } catch {
    // Catalog mapping is optional.
  }

  let ordersInserted = 0;
  let ordersUpdated = 0;
  const supabase = createSupabaseAdmin();
  const syncedAt = new Date().toISOString();

  for (const item of apiOrders) {
    const temuOrderId = item.parentOrderMap?.parentOrderSn?.trim();
    if (!temuOrderId) continue;
    const createdAt = item.parentOrderMap?.parentOrderTime
      ? new Date(item.parentOrderMap.parentOrderTime * 1000).toISOString()
      : START_ISO;
    const status = item.parentOrderMap?.parentOrderStatus ?? 0;

    try {
      await sleep(LOOKUP_DELAY_MS);
      const [amount, detail, shipment] = await Promise.all([
        loadAmount(credentials, temuOrderId),
        loadDetail(credentials, temuOrderId),
        fetchTemuShipmentTracking(credentials, temuOrderId).catch(() => null),
      ]);

      const retailIncl = money(minorToMajor(amount?.parentOrderMap?.retailPriceTotalTaxIncl));
      const shippingCharged = money(minorToMajor(amount?.parentOrderMap?.shippingAmountTotal));
      const tax = money(
        minorToMajor(amount?.parentOrderMap?.taxTotalAfterDiscount) ||
          minorToMajor(amount?.parentOrderMap?.taxTotal),
      );
      const estimated = money(minorToMajor(amount?.parentOrderMap?.estimatedRevenue));
      const customerPaid = money(minorToMajor(amount?.parentOrderMap?.customerPaid));
      const revenue = customerPaid || estimated || money(retailIncl + shippingCharged);
      const subtotal = money(minorToMajor(amount?.parentOrderMap?.retailPriceTotalTaxExcl) || retailIncl);
      const refund = refundsByOrder.get(temuOrderId);
      const refundAmount = refund?.amount ?? 0;
      const cancelled = status === 3;
      const financialStatus = cancelled
        ? "cancelled"
        : refundAmount > 0 && revenue > 0 && refundAmount + 0.009 >= revenue
          ? "refunded"
          : refundAmount > 0
            ? "partially_refunded"
            : "paid";

      let existingRow = byTemuId.get(temuOrderId) ?? null;
      if (!existingRow) {
        const createdMs = Date.parse(createdAt);
        const candidates = unmatchedShopify.filter((row) => {
          const delta = Math.abs(Date.parse(row.created_at) - createdMs);
          const revenueDelta = Math.abs(Number(row.revenue) - revenue);
          return delta <= 36 * 60 * 60 * 1000 && (revenue <= 0 || revenueDelta <= 0.05);
        });
        if (candidates.length === 1) {
          existingRow = candidates[0]!;
          unmatchedShopify.splice(unmatchedShopify.indexOf(existingRow), 1);
        }
      }

      if (existingRow) {
        if (!isTemuRow(existingRow) || existingRow.ebay_order_id || existingRow.amazon_order_id) {
          errors.push(`Skipped non-Temu row ${existingRow.shopify_id} for ${temuOrderId}.`);
          continue;
        }
        if (dryRun) {
          ordersUpdated += 1;
          byTemuId.set(temuOrderId, existingRow);
          continue;
        }
        const patch: {
          temu_order_id: string;
          temu_fees_synced_at: string;
          synced_at: string;
          shipping_label_cost?: number;
          tracking_numbers?: string[];
          shipping_carrier?: string;
          refund_amount?: number;
          refunded_at?: string | null;
          financial_status?: string;
          cancelled_at?: string;
          revenue?: number;
          subtotal?: number;
          tax?: number;
          shipping_charged?: number;
        } = {
          temu_order_id: temuOrderId,
          temu_fees_synced_at: syncedAt,
          synced_at: syncedAt,
        };
        if (shipment?.labelCost != null) patch.shipping_label_cost = shipment.labelCost;
        if (shipment?.trackingNumbers.length) patch.tracking_numbers = shipment.trackingNumbers;
        if (shipment?.carrier) patch.shipping_carrier = shipment.carrier;
        if (refundAmount > 0) {
          patch.refund_amount = refundAmount;
          patch.refunded_at = refund?.refundedAt ?? null;
          patch.financial_status = financialStatus;
        } else if (cancelled) {
          patch.financial_status = "cancelled";
          patch.cancelled_at = createdAt;
        }
        if (Number(existingRow.revenue) <= 0 && revenue > 0) {
          patch.revenue = revenue;
          patch.subtotal = subtotal;
          patch.tax = tax;
          patch.shipping_charged = shippingCharged;
        }
        const { error } = await supabase
          .from("orders")
          .update(patch)
          .eq("shopify_id", existingRow.shopify_id)
          .is("ebay_order_id", null)
          .is("amazon_order_id", null);
        if (error) {
          errors.push(`Update ${temuOrderId}: ${error.message}`);
          continue;
        }
        existingRow.temu_order_id = temuOrderId;
        byTemuId.set(temuOrderId, existingRow);
        ordersUpdated += 1;
        continue;
      }

      const lines = lineItemsFrom(
        { ...item, orderList: detail?.orderList ?? item.orderList },
        amount,
      ).map((line) => ({
        ...line,
        sku: (line.temuSku && catalogSku.get(line.temuSku.toLowerCase())) || line.sku,
      }));
      if (lines.length === 0) {
        errors.push(`Temu ${temuOrderId} had no order lines.`);
        continue;
      }

      if (dryRun) {
        ordersInserted += 1;
        continue;
      }

      const clash = await supabase
        .from("orders")
        .select("shopify_id")
        .eq("temu_order_id", temuOrderId)
        .limit(1);
      if (clash.data && clash.data.length > 0) {
        ordersUpdated += 1;
        continue;
      }

      const shopifyId = uniqueSyntheticId(temuOrderId, usedShopifyIds);
      const stored: StoredOrder = withComputedFinancials({
        shopifyId,
        orderNumber: temuOrderId,
        createdAt,
        cancelledAt: cancelled ? createdAt : null,
        financialStatus,
        fulfillmentStatus: status === 4 || status === 5 ? "fulfilled" : null,
        tags: `Temu, temu-order-${temuOrderId}`,
        buyerName: null,
        ebayUsername: null,
        ebayOrderId: null,
        amazonOrderId: null,
        temuOrderId,
        amazonDeliverByAt: null,
        ebayDeliverByAt: null,
        shippingAddress: detail?.parentOrderMap?.regionName1
          ? {
              address1: null,
              address2: null,
              city: detail.parentOrderMap.regionName3 ?? null,
              province: detail.parentOrderMap.regionName2 ?? null,
              zip: null,
              country: detail.parentOrderMap.regionName1 ?? null,
              countryCode:
                /united kingdom|great britain/i.test(detail.parentOrderMap.regionName1 ?? "")
                  ? "GB"
                  : null,
              phone: null,
            }
          : null,
        latitude: null,
        longitude: null,
        geocodeRegion: null,
        geocodedAt: null,
        currency: amount?.parentOrderMap?.estimatedRevenue?.currency || "GBP",
        revenue,
        refundAmount,
        refundedAt: refund?.refundedAt ?? null,
        subtotal,
        tax,
        shippingCharged,
        shippingLabelCost: shipment?.labelCost ?? null,
        shippingLabelGid: null,
        ebayFeeRate: null,
        ebayAdsFeeRate: null,
        ebayFeesActual: null,
        ebayAdsFeeActual: null,
        ebayFeesSyncedAt: null,
        amazonFeesActual: null,
        amazonAdsFeeActual: null,
        amazonFeesSyncedAt: null,
        temuFeesActual: null,
        temuAdjustmentActual: null,
        temuFeesSyncedAt: syncedAt,
        productCost: null,
        productCostManual: false,
        shippingService: null,
        shippingCarrier: shipment?.carrier ?? null,
        trackingNumbers: shipment?.trackingNumbers ?? [],
        trackingUrl: null,
        shipmentStatus: status === 5 ? "delivered" : status === 4 ? "in_transit" : null,
        deliveredAt: null,
        itemCount: lines.reduce((sum, line) => sum + line.quantity, 0),
        platformFee: null,
        cost: null,
        profit: null,
        lineItems: lines,
      });

      let withCosts = stored;
      try {
        const costed = await applyProductCostsToOrders([stored]);
        withCosts = costed[0] ?? stored;
      } catch (error) {
        errors.push(`Product costs ${temuOrderId}: ${fail(error)}`);
      }

      const { error: insertError } = await supabase.from("orders").insert({
        shopify_id: withCosts.shopifyId,
        order_number: withCosts.orderNumber,
        created_at: withCosts.createdAt,
        cancelled_at: withCosts.cancelledAt,
        financial_status: withCosts.financialStatus,
        fulfillment_status: withCosts.fulfillmentStatus,
        tags: withCosts.tags,
        buyer_name: withCosts.buyerName,
        temu_order_id: temuOrderId,
        currency: withCosts.currency,
        revenue: withCosts.revenue,
        refund_amount: withCosts.refundAmount,
        refunded_at: withCosts.refundedAt,
        subtotal: withCosts.subtotal,
        tax: withCosts.tax,
        shipping_charged: withCosts.shippingCharged,
        shipping_label_cost: withCosts.shippingLabelCost,
        shipping_carrier: withCosts.shippingCarrier,
        tracking_numbers: withCosts.trackingNumbers,
        product_cost: withCosts.productCost,
        product_cost_manual: false,
        item_count: withCosts.itemCount,
        cost: withCosts.cost,
        profit: withCosts.profit,
        shipment_status: withCosts.shipmentStatus,
        shipping_city: withCosts.shippingAddress?.city ?? null,
        shipping_province: withCosts.shippingAddress?.province ?? null,
        shipping_country: withCosts.shippingAddress?.country ?? null,
        shipping_country_code: withCosts.shippingAddress?.countryCode ?? null,
        temu_fees_actual: null,
        temu_adjustment_actual: null,
        temu_fees_synced_at: syncedAt,
        synced_at: syncedAt,
      });
      if (insertError) {
        if (/duplicate|unique/i.test(insertError.message)) {
          errors.push(`Insert skipped for ${temuOrderId}: ${insertError.message}`);
          continue;
        }
        errors.push(`Insert ${temuOrderId}: ${insertError.message}`);
        continue;
      }

      const { error: itemsError } = await supabase.from("order_line_items").insert(
        withCosts.lineItems.map((line) => ({
          shopify_line_item_id: line.id,
          shopify_order_id: withCosts.shopifyId,
          title: line.title,
          quantity: line.quantity,
          sku: line.sku,
          temu_sku: line.temuSku,
          price: line.price,
        })),
      );
      if (itemsError) {
        errors.push(`Items ${temuOrderId}: ${itemsError.message}`);
      }
      ordersInserted += 1;
      byTemuId.set(temuOrderId, {
        shopify_id: withCosts.shopifyId,
        order_number: withCosts.orderNumber,
        created_at: withCosts.createdAt,
        tags: withCosts.tags,
        temu_order_id: temuOrderId,
        revenue: withCosts.revenue,
        shipping_label_cost: withCosts.shippingLabelCost,
        refund_amount: withCosts.refundAmount,
        financial_status: withCosts.financialStatus,
        ebay_order_id: null,
        amazon_order_id: null,
      });
    } catch (error) {
      errors.push(`Temu ${temuOrderId}: ${fail(error)}`);
    }
  }

  const afterRows = await loadExistingOrders();
  const temuAfter = afterRows.filter(
    (row) =>
      (Boolean(row.temu_order_id?.trim()) || (row.tags ?? "").toLowerCase().includes("temu")) &&
      row.created_at >= START_ISO &&
      !row.ebay_order_id &&
      !row.amazon_order_id,
  );
  const idCounts = new Map<string, number>();
  for (const row of afterRows) {
    const id = row.temu_order_id?.trim();
    if (!id) continue;
    idCounts.set(id, (idCounts.get(id) ?? 0) + 1);
  }
  const duplicateTemuOrderIds = [...idCounts.entries()]
    .filter(([, count]) => count > 1)
    .map(([id]) => id);

  const { data: feeRows, error: feeError } = await supabase
    .from("orders")
    .select(
      "temu_order_id, created_at, revenue, shipping_label_cost, refund_amount, temu_fees_actual, temu_adjustment_actual, tags, ebay_order_id, amazon_order_id",
    )
    .gte("created_at", START_ISO)
    .not("temu_order_id", "is", null);
  if (feeError) errors.push(feeError.message);

  const scoped = (feeRows ?? []).filter(
    (row) => !row.ebay_order_id && !row.amazon_order_id,
  );
  const dates = scoped.map((row) => row.created_at).sort();
  const shippingLabelCost = money(
    scoped.reduce((sum, row) => sum + (row.shipping_label_cost != null ? Number(row.shipping_label_cost) : 0), 0),
  );
  const refunds = money(
    scoped.reduce((sum, row) => sum + Number(row.refund_amount ?? 0), 0),
  );
  const refundCount = scoped.filter((row) => Number(row.refund_amount ?? 0) > 0).length;
  const revenue = money(scoped.reduce((sum, row) => sum + Number(row.revenue ?? 0), 0));
  const feesKnown = scoped.filter((row) => row.temu_fees_actual != null);
  const temuFeesActual =
    feesKnown.length > 0
      ? money(feesKnown.reduce((sum, row) => sum + Number(row.temu_fees_actual), 0))
      : null;
  const adjustments = scoped.filter((row) => row.temu_adjustment_actual != null);
  const delayedFulfilment =
    adjustments.length > 0
      ? money(adjustments.reduce((sum, row) => sum + Number(row.temu_adjustment_actual), 0))
      : null;

  notes.push(
    "CSV sanity figures for 2026-08-01 to 2026-12-26: 433 unique orders, service fees -£269.54, shipping labels+adjustments -£1,041.17, 18 refunds totalling -£100.83, delayed fulfilment -£4.00. Those fee/adjustment totals could not be confirmed from the blocked finance CSV download.",
  );
  notes.push(
    `After-sales refunds applied to ${refundsByOrder.size} orders. Shipment API label costs were written to shipping_label_cost when Temu returned an estimated label amount.`,
  );
  if (unmatchedShopify.length > 0) {
    notes.push(
      `${unmatchedShopify.length} existing Temu-tagged Shopify orders still have no temu_order_id after note-attribute recovery and date/revenue matching.`,
    );
  }

  return {
    columnsAdded: ["temu_fees_actual", "temu_adjustment_actual", "temu_fees_synced_at"],
    ordersBefore,
    ordersAfter: temuAfter.length,
    uniqueTemuOrderIds: idCounts.size,
    duplicateTemuOrderIds,
    dateRangeMin: dates[0] ?? null,
    dateRangeMax: dates[dates.length - 1] ?? null,
    ordersInserted,
    ordersUpdated,
    totals: {
      gross: revenue,
      revenue,
      temuFeesActual,
      shippingLabelCost,
      refunds,
      refundCount,
      delayedFulfilment,
    },
    ordersMissingFeesCount: scoped.filter((row) => row.temu_fees_actual == null).length,
    apiLimitations,
    notes,
    errors,
  };
}
