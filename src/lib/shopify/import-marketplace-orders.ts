import {
  fetchRecentAmazonCancelledIds,
  fetchRecentAmazonSales,
} from "@/lib/amazon/recent-orders";
import { AmazonApiError } from "@/lib/amazon/client";
import { getStoredAmazonRefreshToken } from "@/lib/amazon/token-store";
import {
  fetchRecentEbayCancelledIds,
  fetchRecentEbaySales,
} from "@/lib/ebay/recent-orders";
import { EbayApiError } from "@/lib/ebay/errors";
import { ebayOrderIdLookupVariants } from "@/lib/ebay/order-id";
import { getStoredEbayRefreshToken } from "@/lib/ebay/token-store";
import {
  marketplaceOrderTag,
  type MarketplaceSale,
} from "@/lib/marketplace-orders/types";
import { TemuApiError } from "@/lib/temu/client";
import {
  fetchRecentTemuCancelledIds,
  fetchRecentTemuSales,
} from "@/lib/temu/recent-orders";
import { getStoredTemuCredentials } from "@/lib/temu/token-store";
import { cancelShopifyMarketplaceOrder } from "@/lib/shopify/cancel-marketplace-order";
import { fillShopifyOrderAddress } from "@/lib/shopify/fill-order-address";
import { fulfillShopifyOrderWithTracking } from "@/lib/shopify/fulfill-order";
import { shopifyAdminGraphql } from "@/lib/shopify/graphql";
import { createSupabaseAdmin } from "@/lib/supabase/client";
import { isSupabaseConfigured } from "@/lib/supabase/config";

export type MarketplaceImportResult = {
  created: number;
  skipped: number;
  ebayCreated: number;
  amazonCreated: number;
  temuCreated: number;
  temuDispatched: number;
  unmatchedSkus: string[];
  addressesUpdated: number;
  cancelled: number;
  errors: string[];
};

const EMPTY: MarketplaceImportResult = {
  created: 0,
  skipped: 0,
  ebayCreated: 0,
  amazonCreated: 0,
  temuCreated: 0,
  temuDispatched: 0,
  unmatchedSkus: [],
  addressesUpdated: 0,
  cancelled: 0,
  errors: [],
};

function shopifyNumericId(gid: string): number | null {
  const match = gid.match(/\/Order\/(\d+)\s*$/);
  if (!match?.[1]) return null;
  const id = Number(match[1]);
  return Number.isFinite(id) ? id : null;
}

function shopifyCarrierName(carrier: string | null | undefined): string | undefined {
  const raw = carrier?.trim();
  if (!raw) return undefined;
  const lower = raw.toLowerCase();
  if (lower.includes("evri") || lower.includes("hermes")) return "Evri";
  if (lower.includes("royal mail")) return "Royal Mail";
  if (lower.includes("yodel")) return "Yodel";
  if (lower.includes("dpd")) return "DPD";
  if (lower.includes("ups")) return "UPS";
  if (lower.includes("fedex")) return "FedEx";
  if (lower.includes("dhl")) return "DHL Express";
  return raw;
}

/**
 * Amazon order import is on by default.
 * Set AMAZON_ORDER_IMPORT_ENABLED=false to pause creating/cancelling Amazon
 * orders in Shopify. Fees, listings, and the repricer stay connected either way.
 */
function isAmazonOrderImportEnabled(): boolean {
  const raw = process.env.AMAZON_ORDER_IMPORT_ENABLED?.trim().toLowerCase();
  if (!raw) return true;
  return !(raw === "0" || raw === "false" || raw === "off" || raw === "no");
}

function splitName(name: string | null): { firstName: string; lastName: string } {
  const parts = name?.trim().split(/\s+/).filter(Boolean) ?? [];
  if (parts.length === 0) return { firstName: "Customer", lastName: "-" };
  if (parts.length === 1) return { firstName: parts[0]!, lastName: "-" };
  return { firstName: parts[0]!, lastName: parts.slice(1).join(" ") };
}

function countryCode(value: string | null): string | null {
  const code = value?.trim().toUpperCase();
  if (!code) return null;
  if (code === "UK") return "GB";
  return /^[A-Z]{2}$/.test(code) ? code : null;
}

/** Shopify rejects the whole order when the phone is not a valid international number. */
function shopifyPhone(value: string | null | undefined, country: string | null): string | null {
  const raw = value?.trim();
  if (!raw) return null;
  let digits = raw.replace(/[^\d+]/g, "");
  if (digits.startsWith("00")) digits = `+${digits.slice(2)}`;
  if (!digits.startsWith("+") && digits.startsWith("0") && country === "GB") {
    digits = `+44${digits.slice(1)}`;
  }
  if (!digits.startsWith("+") && country === "GB" && digits.startsWith("44")) {
    digits = `+${digits}`;
  }
  if (!digits.startsWith("+")) return null;
  const national = digits.slice(1);
  if (!/^\d{8,15}$/.test(national)) return null;
  return `+${national}`;
}

async function alreadyInDatabase(sale: MarketplaceSale): Promise<boolean> {
  if (!isSupabaseConfigured()) return false;
  const supabase = createSupabaseAdmin();
  if (sale.channel === "Temu") {
    const tag = marketplaceOrderTag(sale.channel, sale.orderId);
    const { data, error } = await supabase
      .from("orders")
      .select("shopify_id")
      .ilike("tags", `%${tag}%`)
      .limit(1);
    if (error) return false;
    return Boolean(data && data.length > 0);
  }

  const column = sale.channel === "eBay" ? "ebay_order_id" : "amazon_order_id";
  const ids =
    sale.channel === "eBay" ? ebayOrderIdLookupVariants(sale.orderId) : [sale.orderId];

  for (const id of ids) {
    const { data, error } = await supabase
      .from("orders")
      .select("shopify_id")
      .eq(column, id)
      .limit(1);
    if (error) return false;
    if (data && data.length > 0) return true;
  }

  if (sale.channel === "Amazon") {
    const tag = marketplaceOrderTag("Amazon", sale.orderId);
    const { data, error } = await supabase
      .from("orders")
      .select("shopify_id")
      .ilike("tags", `%${tag}%`)
      .limit(1);
    if (error) return false;
    if (data && data.length > 0) return true;
  }
  return false;
}

async function alreadyInShopify(sale: MarketplaceSale): Promise<boolean> {
  const data = await shopifyAdminGraphql<{
    orders: { edges: Array<{ node: { id: string } }> };
  }>(
    `#graphql
      query ExistingMarketplaceOrder($query: String!) {
        orders(first: 1, query: $query) {
          edges { node { id } }
        }
      }
    `,
    { query: `tag:"${marketplaceOrderTag(sale.channel, sale.orderId).replace(/"/g, '\\"')}"` },
  );
  return data.orders.edges.length > 0;
}

async function variantIdForSku(sku: string): Promise<string | null> {
  const escaped = sku.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  const data = await shopifyAdminGraphql<{
    productVariants: { edges: Array<{ node: { id: string; sku: string | null } }> };
  }>(
    `#graphql
      query VariantIdBySku($query: String!) {
        productVariants(first: 5, query: $query) {
          edges { node { id sku } }
        }
      }
    `,
    { query: `sku:"${escaped}"` },
  );
  const match = data.productVariants.edges.find(
    (edge) => edge.node.sku?.trim().toLowerCase() === sku.toLowerCase(),
  );
  return match?.node.id ?? null;
}

function money(amount: number, currency: string) {
  return {
    shopMoney: {
      amount: amount.toFixed(2),
      currencyCode: currency.toUpperCase(),
    },
  };
}

async function createShopifyOrder(
  sale: MarketplaceSale,
): Promise<{ unmatched: string[]; shopifyId: number }> {
  const unmatched: string[] = [];
  const lineItems = [];
  for (const line of sale.lines) {
    const variantId = line.sku ? await variantIdForSku(line.sku) : null;
    if (line.sku && !variantId) unmatched.push(line.sku);
    lineItems.push({
      ...(variantId
        ? { variantId }
        : { title: line.title, sku: line.sku }),
      quantity: line.quantity,
      requiresShipping: true,
      ...(line.properties?.length ? { properties: line.properties } : {}),
      priceSet: money(line.unitPrice, sale.currency),
    });
  }

  const goods = sale.lines.reduce(
    (sum, line) => sum + line.unitPrice * line.quantity,
    0,
  );
  const total = goods + sale.shipping;
  const address = sale.address;
  const country = countryCode(address?.countryCode ?? null);
  const { firstName, lastName } = splitName(address?.name ?? null);
  const phone = shopifyPhone(address?.phone ?? null, country);
  const mailing =
    address?.address1 && address.city && address.zip && country
      ? {
          firstName,
          lastName,
          address1: address.address1,
          address2: address.address2,
          city: address.city,
          province: address.province,
          zip: address.zip,
          countryCode: country,
          ...(phone ? { phone } : {}),
        }
      : null;

  const attributeName =
    sale.channel === "eBay"
      ? "eBay Order Id"
      : sale.channel === "Amazon"
        ? "Amazon Order Id"
        : "Temu Order Id";

  const orderInput = {
        currency: sale.currency.toUpperCase(),
        processedAt: sale.createdAt,
        ...(sale.email ? { email: sale.email } : {}),
        ...(phone ? { phone } : {}),
        tags: [sale.channel, marketplaceOrderTag(sale.channel, sale.orderId)],
        note: `Imported from ${sale.channel} order ${sale.orderId}${
          sale.channel === "Temu" && total <= 0 ? " Price was not available from Temu." : ""
        }`,
        customAttributes: [{ key: attributeName, value: sale.orderId }],
        taxesIncluded: true,
        lineItems,
        ...(mailing
          ? { shippingAddress: mailing, billingAddress: mailing }
          : {}),
        shippingLines:
          sale.shipping > 0
            ? [
                {
                  title: "Postage",
                  priceSet: money(sale.shipping, sale.currency),
                },
              ]
            : [],
        ...(total > 0
          ? {
              transactions: [
                {
                  kind: "SALE" as const,
                  status: "SUCCESS" as const,
                  gateway: sale.channel,
                  amountSet: money(total, sale.currency),
                },
              ],
            }
          : {}),
      };

  const mutation = `#graphql
      mutation CreateMarketplaceOrder($order: OrderCreateOrderInput!, $options: OrderCreateOptionsInput) {
        orderCreate(order: $order, options: $options) {
          userErrors { field message }
          order { id }
        }
      }
    `;
  const options = {
    inventoryBehaviour: "DECREMENT_IGNORING_POLICY" as const,
    sendReceipt: false,
    sendFulfillmentReceipt: false,
  };

  let data = await shopifyAdminGraphql<{
    orderCreate: {
      userErrors: Array<{ message: string }>;
      order: { id: string } | null;
    };
  }>(mutation, { options, order: orderInput });

  if (
    data.orderCreate.userErrors.some((error) => /phone/i.test(error.message))
  ) {
    const { phone: _ignored, shippingAddress, billingAddress, ...rest } = orderInput;
    const withoutPhone = (address?: { phone?: string | null }) => {
      if (!address) return undefined;
      const { phone: _addressPhone, ...fields } = address;
      return fields;
    };
    data = await shopifyAdminGraphql<{
      orderCreate: {
        userErrors: Array<{ message: string }>;
        order: { id: string } | null;
      };
    }>(mutation, {
      options,
      order: {
        ...rest,
        ...(shippingAddress ? { shippingAddress: withoutPhone(shippingAddress) } : {}),
        ...(billingAddress ? { billingAddress: withoutPhone(billingAddress) } : {}),
      },
    });
  }

  const errors = data.orderCreate.userErrors.map((error) => error.message);
  if (errors.length > 0 || !data.orderCreate.order) {
    throw new Error(errors.join("; ") || "Shopify did not create the order.");
  }
  const shopifyId = shopifyNumericId(data.orderCreate.order.id);
  if (shopifyId == null) {
    throw new Error("Shopify returned an order id that could not be parsed.");
  }
  return { unmatched, shopifyId };
}

async function fulfillImportedTemuOrder(
  sale: MarketplaceSale,
  shopifyId: number,
): Promise<boolean> {
  const trackingNumber = sale.trackingNumbers?.find((number) => number.trim());
  if (!trackingNumber) return false;
  const result = await fulfillShopifyOrderWithTracking({
    shopifyOrderId: shopifyId,
    trackingNumber: trackingNumber.trim(),
    trackingCompany: shopifyCarrierName(sale.shippingCarrier),
    notifyCustomer: false,
  });
  return result === "fulfilled";
}

export async function importMarketplaceOrders(options?: {
  days?: number;
}): Promise<MarketplaceImportResult> {
  const days = Math.min(7, Math.max(1, options?.days ?? 3));
  const result: MarketplaceImportResult = {
    ...EMPTY,
    unmatchedSkus: [],
    errors: [],
  };
  const sales: MarketplaceSale[] = [];

  if (await getStoredEbayRefreshToken()) {
    try {
      sales.push(...(await fetchRecentEbaySales(days)));
    } catch (error) {
      const message =
        error instanceof EbayApiError
          ? error.message
          : error instanceof Error
            ? error.message
            : "Could not load eBay orders.";
      result.errors.push(message);
    }
  }

  if (await getStoredTemuCredentials()) {
    try {
      sales.push(...(await fetchRecentTemuSales(days)));
    } catch (error) {
      const message =
        error instanceof TemuApiError
          ? error.message
          : error instanceof Error
            ? error.message
            : "Could not load Temu orders.";
      result.errors.push(message);
    }
  }

  if (isAmazonOrderImportEnabled() && (await getStoredAmazonRefreshToken())) {
    try {
      const amazon = await fetchRecentAmazonSales(days);
      sales.push(...amazon.sales);
      if (amazon.addressError) result.errors.push(amazon.addressError);
    } catch (error) {
      const message =
        error instanceof AmazonApiError
          ? error.status === 403
            ? "Amazon refused the order list. The app needs the Inventory and Order Tracking role, then reconnect Amazon in Settings."
            : error.message
          : error instanceof Error
            ? error.message
            : "Could not load Amazon orders.";
      result.errors.push(message);
    }
  }

  for (const sale of sales) {
    try {
      if ((await alreadyInDatabase(sale)) || (await alreadyInShopify(sale))) {
        result.skipped += 1;
        continue;
      }
      const { unmatched, shopifyId } = await createShopifyOrder(sale);
      result.created += 1;
      if (sale.channel === "eBay") result.ebayCreated += 1;
      else if (sale.channel === "Amazon") result.amazonCreated += 1;
      else result.temuCreated += 1;
      result.unmatchedSkus.push(...unmatched);

      if (sale.channel === "Temu" && (sale.trackingNumbers?.length ?? 0) > 0) {
        try {
          if (await fulfillImportedTemuOrder(sale, shopifyId)) {
            result.temuDispatched += 1;
          }
        } catch (error) {
          const message =
            error instanceof Error ? error.message : "Fulfillment failed.";
          result.errors.push(`Temu ${sale.orderId}: Shopify dispatch failed — ${message}`);
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "Create failed.";
      if (/access denied|write_orders/i.test(message)) {
        result.errors.push(
          "Shopify needs the write_orders permission. Add that scope on the app, reinstall it on the store, then sync again.",
        );
        break;
      }
      result.errors.push(`${sale.channel} ${sale.orderId}: ${message}`);
    }
  }

  let addressFills = 0;
  for (const sale of sales) {
    if (sale.channel === "eBay" || addressFills >= 20) continue;
    if (!sale.address?.address1) continue;
    try {
      if (await fillShopifyOrderAddress(sale)) {
        addressFills += 1;
        result.addressesUpdated += 1;
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "Address update failed.";
      result.errors.push(`Amazon ${sale.orderId}: ${message}`);
    }
  }

  const cancelDays = 14;
  if (await getStoredEbayRefreshToken()) {
    try {
      const cancelledIds = await fetchRecentEbayCancelledIds(cancelDays);
      await cancelImportedOrders("eBay", cancelledIds, result);
    } catch (error) {
      const message =
        error instanceof EbayApiError
          ? error.message
          : error instanceof Error
            ? error.message
            : "Could not load cancelled eBay orders.";
      result.errors.push(message);
    }
  }

  if (await getStoredTemuCredentials()) {
    try {
      const cancelledIds = await fetchRecentTemuCancelledIds(cancelDays);
      await cancelImportedOrders("Temu", cancelledIds, result);
    } catch (error) {
      const message =
        error instanceof TemuApiError
          ? error.message
          : error instanceof Error
            ? error.message
            : "Could not load cancelled Temu orders.";
      result.errors.push(message);
    }
  }

  if (isAmazonOrderImportEnabled() && (await getStoredAmazonRefreshToken())) {
    try {
      const cancelledIds = await fetchRecentAmazonCancelledIds(cancelDays);
      await cancelImportedOrders("Amazon", cancelledIds, result);
    } catch (error) {
      const message =
        error instanceof AmazonApiError
          ? error.message
          : error instanceof Error
            ? error.message
            : "Could not load cancelled Amazon orders.";
      result.errors.push(message);
    }
  }

  result.unmatchedSkus = [...new Set(result.unmatchedSkus)];
  return result;
}

async function cancelImportedOrders(
  channel: MarketplaceSale["channel"],
  orderIds: string[],
  result: MarketplaceImportResult,
) {
  let attempted = 0;
  for (const orderId of orderIds) {
    if (attempted >= 15) break;
    attempted += 1;
    try {
      const outcome = await cancelShopifyMarketplaceOrder(channel, orderId);
      if (outcome === "cancelled") result.cancelled += 1;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Cancel failed.";
      result.errors.push(`${channel} ${orderId}: ${message}`);
    }
  }
}
