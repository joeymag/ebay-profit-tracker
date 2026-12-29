import { amazonFetch } from "@/lib/amazon/client";
import { getAmazonConfig } from "@/lib/amazon/config";
import { normalizeAmazonOrderId } from "@/lib/amazon/order-id";

export type AmazonHistoricalOrder = {
  amazonOrderId: string;
  purchaseDate: string;
  lastUpdateDate: string | null;
  orderStatus: string;
  fulfillmentChannel: string | null;
  currency: string;
  orderTotal: number;
  buyerName: string | null;
};

export type AmazonHistoricalOrderItem = {
  orderItemId: string;
  sku: string | null;
  title: string;
  quantity: number;
  itemPrice: number;
  shippingPrice: number;
  tax: number;
};

type AmazonMoney = { CurrencyCode?: string; Amount?: string };

type AmazonOrderPayload = {
  AmazonOrderId?: string;
  PurchaseDate?: string;
  LastUpdateDate?: string;
  OrderStatus?: string;
  FulfillmentChannel?: string;
  OrderTotal?: AmazonMoney;
  BuyerInfo?: { BuyerName?: string };
  ShippingAddress?: { Name?: string };
};

type AmazonOrderItemPayload = {
  OrderItemId?: string;
  SellerSKU?: string;
  Title?: string;
  QuantityOrdered?: number;
  ItemPrice?: AmazonMoney;
  ShippingPrice?: AmazonMoney;
  ItemTax?: AmazonMoney;
  ShippingTax?: AmazonMoney;
};

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function money(value: AmazonMoney | undefined): number {
  const parsed = Number(value?.Amount);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function amazonOrdersLookbackStart(now = new Date()): Date {
  return new Date(now.getTime() - 730 * 24 * 60 * 60 * 1000);
}

export async function listAmazonOrdersInRange(options?: {
  createdAfter?: Date;
  createdBefore?: Date;
}): Promise<AmazonHistoricalOrder[]> {
  const { marketplaceId } = getAmazonConfig();
  const createdBefore =
    options?.createdBefore ?? new Date(Date.now() - 3 * 60 * 1000);
  const createdAfter = options?.createdAfter ?? amazonOrdersLookbackStart();
  const seen = new Set<string>();
  const orders: AmazonHistoricalOrder[] = [];
  let nextToken: string | undefined;

  for (let page = 0; page < 200; page += 1) {
    if (page > 0) await sleep(1200);
    const data = await amazonFetch<{
      payload?: { Orders?: AmazonOrderPayload[]; NextToken?: string };
    }>({
      path: "/orders/v0/orders",
      query: {
        MarketplaceIds: marketplaceId,
        CreatedAfter: createdAfter.toISOString(),
        CreatedBefore: createdBefore.toISOString(),
        MaxResultsPerPage: "100",
        NextToken: nextToken,
      },
      maxRetries: 8,
    });

    for (const order of data.payload?.Orders ?? []) {
      const amazonOrderId = normalizeAmazonOrderId(order.AmazonOrderId);
      if (!amazonOrderId || seen.has(amazonOrderId)) continue;
      seen.add(amazonOrderId);
      orders.push({
        amazonOrderId,
        purchaseDate: order.PurchaseDate || createdAfter.toISOString(),
        lastUpdateDate: order.LastUpdateDate ?? null,
        orderStatus: order.OrderStatus ?? "Unknown",
        fulfillmentChannel: order.FulfillmentChannel ?? null,
        currency: order.OrderTotal?.CurrencyCode || "GBP",
        orderTotal: money(order.OrderTotal),
        buyerName:
          order.ShippingAddress?.Name?.trim() ||
          order.BuyerInfo?.BuyerName?.trim() ||
          null,
      });
    }

    nextToken = data.payload?.NextToken;
    if (!nextToken) break;
  }

  return orders.sort((a, b) => a.purchaseDate.localeCompare(b.purchaseDate));
}

export async function fetchAmazonOrderItems(
  amazonOrderId: string,
): Promise<AmazonHistoricalOrderItem[]> {
  const items: AmazonHistoricalOrderItem[] = [];
  let nextToken: string | undefined;

  for (let page = 0; page < 10; page += 1) {
    if (page > 0) await sleep(600);
    const data = await amazonFetch<{
      payload?: { OrderItems?: AmazonOrderItemPayload[]; NextToken?: string };
    }>({
      path: `/orders/v0/orders/${encodeURIComponent(amazonOrderId)}/orderItems`,
      query: { NextToken: nextToken },
    });

    for (const item of data.payload?.OrderItems ?? []) {
      const quantity = item.QuantityOrdered ?? 0;
      if (quantity <= 0) continue;
      items.push({
        orderItemId: item.OrderItemId?.trim() || `${amazonOrderId}-${items.length + 1}`,
        sku: item.SellerSKU?.trim() || null,
        title: item.Title?.trim() || item.SellerSKU?.trim() || "Amazon item",
        quantity,
        itemPrice: money(item.ItemPrice),
        shippingPrice: money(item.ShippingPrice),
        tax: money(item.ItemTax) + money(item.ShippingTax),
      });
    }

    nextToken = data.payload?.NextToken;
    if (!nextToken) break;
  }

  return items;
}
