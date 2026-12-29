import { getSalesChannel, type SalesChannel } from "@/lib/orders/channel";
import { withComputedFinancials } from "@/lib/orders/financials";
import {
  extractBracketVariantSku,
  normalizeSku,
  resolveLineItemSkuKey,
} from "@/lib/orders/line-item-sku";
import { catalogSkuForTemu } from "@/lib/orders/temu-sku";
import {
  buildProductCatalog,
  getLineItemUnitCost,
} from "@/lib/products/costs";
import type { StoredLineItem, StoredOrder } from "@/lib/orders/types";

/** 27 June 2026 00:00 UK time (BST, UTC+1). */
export const MISSING_COST_FILL_CUTOFF_ISO = "2026-06-26T23:00:00.000Z";

export const LARGE_COST_POUNDS = 50;
export const LARGE_COST_CHANGE_MULTIPLE = 3;

export const LARGE_COST_RULE_TEXT =
  "Confirm before saving a cost of £50 or more per pack, or a change to more than 3 times or less than one third of an existing cost.";

export type MissingCostChannel = SalesChannel;

export type MissingCostProductInput = {
  sku: string;
  title: string;
  unitCost: number | null;
  temuSku: string | null;
  shopifyProductId: number | null;
  supplierCode?: string | null;
};

export type MissingCostLineInput = {
  shopifyOrderId: number;
  title: string;
  quantity: number;
  sku: string | null;
  temuSku: string | null;
};

export type MissingCostOrderInput = {
  shopifyId: number;
  createdAt: string;
  cancelledAt: string | null;
  financialStatus: string;
  tags: string | null;
  productCost: number | null;
  productCostManual: boolean;
  shippingLabelCost: number | null;
  revenue: number;
  refundAmount: number;
  ebayFeeRate: number | null;
  ebayAdsFeeRate: number | null;
  ebayFeesActual: number | null;
  ebayAdsFeeActual: number | null;
  amazonFeesActual: number | null;
  amazonFeesDeferred?: number | null;
  amazonLabelCost?: number | null;
  amazonLabelStatus?: "deferred" | "released" | null;
  amazonPostageSource?:
    | "amazon_label"
    | "amazon_label_deferred"
    | "flat_2_69"
    | "shopify_label"
    | "manual"
    | "fba"
    | "none"
    | null;
  amazonFba?: boolean | null;
  amazonReturnLabelCost?: number | null;
  amazonReturnLabelStatus?: "deferred" | "released" | null;
  fulfillmentStatus?: string | null;
  shippingLabelGid?: string | null;
  trackingNumbers?: string[] | null;
  shipmentStatus?: string | null;
  temuFeesActual: number | null;
  temuAdjustmentActual: number | null;
  ebayOrderId: string | null;
  lineItems: MissingCostLineInput[];
};

export type MissingCostListingInput = {
  sku: string;
  title: string | null;
  status: string | null;
  quantity?: number | null;
  channel: "eBay" | "Amazon";
};

export type TemuSkuAlias = {
  catalogSku: string;
  temuSku: string;
};

export type MissingCostRow = {
  sku: string;
  name: string;
  optionDetails: string | null;
  optionDetailsUnknown: boolean;
  channels: MissingCostChannel[];
  unitsSold90d: number;
  soldRecently: boolean;
  live: boolean;
  liveKnown: boolean;
  temuSku: string | null;
  supplierCode: string | null;
  searchText: string;
};

export type MissingCostFilters = {
  live?: boolean;
  soldRecently?: boolean;
  channel?: MissingCostChannel | "all";
  query?: string;
};

export type ParsedCost =
  | { ok: true; value: number }
  | { ok: false; error: string };

export type OrderFillPlan = {
  shopifyId: number;
  action: "fill" | "leave-unchanged" | "skip";
  reason: string;
  productCost?: number;
  cost?: number | null;
  profit?: number | null;
};

export type SavePreview = {
  ordersWouldFill: number;
  ordersAlreadyHaveCost: number;
  fillShopifyIds: number[];
};

const OPTION_HINT =
  /\b(size|colour|color|pack|mm|cm|white|black|blue|red|green|grey|gray)\b/i;

export function parseCostInput(raw: string): ParsedCost {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: "Enter a cost." };
  }
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(trimmed)) {
    return { ok: false, error: "Cost must be a number." };
  }
  const value = Number(trimmed);
  if (!Number.isFinite(value)) {
    return { ok: false, error: "Cost must be a number." };
  }
  if (value < 0) {
    return { ok: false, error: "Cost cannot be negative." };
  }
  return { ok: true, value };
}

export function isUnusuallyLargeCost(
  nextCost: number,
  existingCost: number | null,
): boolean {
  if (nextCost >= LARGE_COST_POUNDS) {
    return true;
  }
  if (existingCost != null && existingCost > 0) {
    if (nextCost > existingCost * LARGE_COST_CHANGE_MULTIPLE) {
      return true;
    }
    if (nextCost < existingCost / LARGE_COST_CHANGE_MULTIPLE) {
      return true;
    }
  }
  return false;
}

export function normalizeSkuKey(sku: string | null | undefined): string | null {
  const trimmed = sku?.trim();
  return trimmed ? trimmed.toUpperCase() : null;
}

export function skusClash(a: string, b: string): boolean {
  const left = normalizeSkuKey(a);
  const right = normalizeSkuKey(b);
  return Boolean(left && right && left === right);
}

export function findDuplicateSku(input: {
  sku: string;
  products: Array<{ sku: string; temuSku: string | null }>;
  aliases: TemuSkuAlias[];
}): string | null {
  const needle = normalizeSkuKey(input.sku);
  if (!needle) {
    return "SKU is required.";
  }

  for (const product of input.products) {
    if (skusClash(product.sku, input.sku)) {
      return `SKU ${product.sku} already exists.`;
    }
    if (product.temuSku && skusClash(product.temuSku, input.sku)) {
      return `SKU clashes with Temu SKU alias ${product.temuSku}.`;
    }
  }

  for (const alias of input.aliases) {
    if (skusClash(alias.temuSku, input.sku)) {
      return `SKU clashes with Temu SKU alias ${alias.temuSku}.`;
    }
  }

  return null;
}

export function isCancelledOrder(order: {
  cancelledAt: string | null;
  financialStatus: string;
}): boolean {
  if (order.cancelledAt) {
    return true;
  }
  const status = order.financialStatus.trim().toLowerCase();
  return status === "cancelled" || status === "canceled" || status === "voided";
}

export function isOnOrAfterFillCutoff(createdAt: string): boolean {
  return new Date(createdAt).getTime() >= new Date(MISSING_COST_FILL_CUTOFF_ISO).getTime();
}

export function soldSinceIso(now = new Date(), days = 90): string {
  return new Date(now.getTime() - days * 24 * 60 * 60 * 1000).toISOString();
}

function addKey(map: Map<string, string>, key: string | null, catalogSku: string) {
  if (!key || map.has(key)) {
    return;
  }
  map.set(key, catalogSku);
}

export function buildCatalogSkuIndex(
  products: Array<{ sku: string; temuSku: string | null }>,
  aliases: TemuSkuAlias[],
): Map<string, string> {
  const index = new Map<string, string>();
  for (const product of products) {
    addKey(index, normalizeSku(product.sku), product.sku);
    if (product.temuSku) {
      addKey(index, normalizeSku(product.temuSku), product.sku);
      addKey(index, normalizeSku(catalogSkuForTemu(product.temuSku)), product.sku);
    }
  }
  for (const alias of aliases) {
    addKey(index, normalizeSku(alias.temuSku), alias.catalogSku);
    addKey(index, normalizeSku(catalogSkuForTemu(alias.temuSku)), alias.catalogSku);
  }
  return index;
}

export function resolveLineCatalogSku(
  line: Pick<MissingCostLineInput, "sku" | "title" | "temuSku">,
  index: Map<string, string>,
): string | null {
  const shopifyKey = resolveLineItemSkuKey(line.sku, line.title);
  if (shopifyKey && index.has(shopifyKey)) {
    return index.get(shopifyKey) ?? null;
  }

  if (line.temuSku?.trim()) {
    const temuKey = normalizeSku(line.temuSku);
    if (temuKey && index.has(temuKey)) {
      return index.get(temuKey) ?? null;
    }
    const legacyKey = normalizeSku(catalogSkuForTemu(line.temuSku));
    if (legacyKey && index.has(legacyKey)) {
      return index.get(legacyKey) ?? null;
    }
  }

  return shopifyKey;
}

export function lineMatchesProduct(
  line: Pick<MissingCostLineInput, "sku" | "title" | "temuSku">,
  productSku: string,
  index: Map<string, string>,
): boolean {
  const resolved = resolveLineCatalogSku(line, index);
  return Boolean(resolved && skusClash(resolved, productSku));
}

export function recordedOptionDetails(input: {
  productTitle: string;
  lineTitles: string[];
  listingTitles: string[];
}): string | null {
  const details = new Set<string>();

  const productBracket = extractBracketVariantSku(input.productTitle);
  if (productBracket) {
    details.add(productBracket);
  }

  const paren = input.productTitle.match(/\(([^)]+)\)\s*$/);
  if (paren?.[1]?.trim() && OPTION_HINT.test(paren[1])) {
    details.add(paren[1].trim());
  }

  for (const title of input.lineTitles) {
    const bracket = extractBracketVariantSku(title);
    if (bracket) {
      details.add(bracket);
    }
  }

  for (const title of input.listingTitles) {
    const trimmed = title.trim();
    if (!trimmed) continue;
    if (trimmed.toLowerCase() === input.productTitle.trim().toLowerCase()) {
      continue;
    }
    const bracket = extractBracketVariantSku(trimmed);
    if (bracket) {
      details.add(bracket);
      continue;
    }
    if (OPTION_HINT.test(trimmed) && trimmed.length <= 80) {
      details.add(trimmed);
    }
  }

  if (!details.size) {
    return null;
  }
  return [...details].join(" · ");
}

export function displayNameForProduct(
  title: string,
  optionDetails: string | null,
): string {
  const base = title.trim() || "Untitled product";
  if (!optionDetails) {
    return base;
  }
  if (base.toLowerCase().includes(optionDetails.toLowerCase())) {
    return base;
  }
  return `${base} — ${optionDetails}`;
}

export function isEbayListingActive(status: string | null | undefined): boolean {
  return (status ?? "").trim().toLowerCase() === "active";
}

export function isAmazonListingBuyable(
  status: string | null | undefined,
  quantity?: number | null,
): boolean {
  const normalized = (status ?? "").trim().toUpperCase();
  if (!normalized) {
    return false;
  }
  if (normalized.includes("BUYABLE")) {
    return true;
  }
  if (
    (normalized === "ACTIVE" || normalized === "DISCOVERABLE") &&
    quantity != null &&
    quantity > 0
  ) {
    return true;
  }
  return false;
}

function listingMatchesProduct(
  listingSku: string,
  product: { sku: string; temuSku: string | null },
): boolean {
  return (
    skusClash(listingSku, product.sku) ||
    Boolean(product.temuSku && skusClash(listingSku, product.temuSku))
  );
}

export function buildMissingCostRows(input: {
  products: MissingCostProductInput[];
  orders: MissingCostOrderInput[];
  aliases: TemuSkuAlias[];
  listings: MissingCostListingInput[];
  ebayListingsLoaded: boolean;
  amazonListingsLoaded: boolean;
  now?: Date;
}): MissingCostRow[] {
  const missing = input.products.filter((product) => product.unitCost == null);
  const index = buildCatalogSkuIndex(input.products, input.aliases);
  const since = soldSinceIso(input.now ?? new Date());
  const titleCounts = new Map<string, number>();
  for (const product of missing) {
    const key = product.title.trim().toLowerCase();
    titleCounts.set(key, (titleCounts.get(key) ?? 0) + 1);
  }

  const rows: MissingCostRow[] = missing.map((product) => {
    const matchingOrders = input.orders.filter((order) =>
      order.lineItems.some((line) => lineMatchesProduct(line, product.sku, index)),
    );
    const recentOrders = matchingOrders.filter(
      (order) =>
        !isCancelledOrder(order) &&
        new Date(order.createdAt).getTime() >= new Date(since).getTime(),
    );

    let unitsSold90d = 0;
    const lineTitles: string[] = [];
    const channels = new Set<MissingCostChannel>();

    for (const order of matchingOrders) {
      channels.add(getSalesChannel(order.tags));
    }

    for (const order of recentOrders) {
      for (const line of order.lineItems) {
        if (!lineMatchesProduct(line, product.sku, index)) continue;
        unitsSold90d += line.quantity;
        if (line.title.trim()) {
          lineTitles.push(line.title);
        }
      }
    }

    const productListings = input.listings.filter((listing) =>
      listingMatchesProduct(listing.sku, product),
    );
    const listingTitles = productListings
      .map((listing) => listing.title?.trim() ?? "")
      .filter(Boolean);

    let ebayLive = false;
    let amazonLive = false;
    const ebayKnown = input.ebayListingsLoaded;
    let amazonKnown = input.amazonListingsLoaded;

    for (const listing of productListings) {
      if (listing.channel === "eBay") {
        channels.add("eBay");
        if (isEbayListingActive(listing.status)) {
          ebayLive = true;
        }
      }
      if (listing.channel === "Amazon") {
        channels.add("Amazon");
        if (listing.status == null || listing.status.trim() === "") {
          amazonKnown = false;
        }
        if (isAmazonListingBuyable(listing.status, listing.quantity)) {
          amazonLive = true;
        }
      }
    }

    if (product.temuSku) {
      channels.add("Temu");
    }
    if (!channels.size) {
      channels.add("Other");
    }

    const optionDetails = recordedOptionDetails({
      productTitle: product.title,
      lineTitles,
      listingTitles,
    });
    const sharedTitle =
      (titleCounts.get(product.title.trim().toLowerCase()) ?? 0) > 1;
    const optionDetailsUnknown = !optionDetails && sharedTitle;

    const live = ebayLive || amazonLive;
    const liveKnown = live || ebayKnown || amazonKnown;

    const name = displayNameForProduct(product.title, optionDetails);
    const searchText = [
      name,
      product.title,
      product.sku,
      product.temuSku ?? "",
      optionDetails ?? "",
      optionDetailsUnknown ? "Option details unknown" : "",
      product.supplierCode ?? "",
    ]
      .join(" ")
      .toLowerCase();

    return {
      sku: product.sku,
      name,
      optionDetails,
      optionDetailsUnknown,
      channels: [...channels],
      unitsSold90d,
      soldRecently: unitsSold90d > 0,
      live,
      liveKnown,
      temuSku: product.temuSku,
      supplierCode: product.supplierCode ?? null,
      searchText,
    };
  });

  return sortMissingCostRows(rows);
}

export function sortMissingCostRows(rows: MissingCostRow[]): MissingCostRow[] {
  return [...rows].sort((a, b) => {
    if (a.soldRecently !== b.soldRecently) {
      return a.soldRecently ? -1 : 1;
    }
    if (a.unitsSold90d !== b.unitsSold90d) {
      return b.unitsSold90d - a.unitsSold90d;
    }
    return a.name.localeCompare(b.name, "en-GB");
  });
}

export function filterMissingCostRows(
  rows: MissingCostRow[],
  filters: MissingCostFilters,
): MissingCostRow[] {
  const query = filters.query?.trim().toLowerCase() ?? "";
  return rows.filter((row) => {
    if (filters.live && !row.live) {
      return false;
    }
    if (filters.soldRecently && !row.soldRecently) {
      return false;
    }
    if (
      filters.channel &&
      filters.channel !== "all" &&
      !row.channels.includes(filters.channel)
    ) {
      return false;
    }
    if (query && !row.searchText.includes(query)) {
      return false;
    }
    return true;
  });
}

export function computeCompleteOrderProductCost(
  lineItems: Pick<StoredLineItem, "sku" | "quantity" | "title" | "temuSku">[],
  catalog: ReturnType<typeof buildProductCatalog>,
): number | null {
  if (!lineItems.length) {
    return null;
  }

  let total = 0;
  for (const item of lineItems) {
    const unitCost = getLineItemUnitCost(
      item.sku,
      catalog,
      item.title,
      item.temuSku,
    );
    if (unitCost == null) {
      return null;
    }
    total += unitCost * item.quantity;
  }
  return total;
}

function toStoredOrder(order: MissingCostOrderInput): StoredOrder {
  return {
    shopifyId: order.shopifyId,
    orderNumber: String(order.shopifyId),
    createdAt: order.createdAt,
    cancelledAt: order.cancelledAt,
    financialStatus: order.financialStatus,
    fulfillmentStatus: order.fulfillmentStatus ?? null,
    tags: order.tags,
    buyerName: null,
    ebayUsername: null,
    ebayOrderId: order.ebayOrderId,
    amazonOrderId: null,
    temuOrderId: null,
    amazonDeliverByAt: null,
    ebayDeliverByAt: null,
    shippingAddress: null,
    latitude: null,
    longitude: null,
    geocodeRegion: null,
    geocodedAt: null,
    currency: "GBP",
    revenue: order.revenue,
    refundAmount: order.refundAmount,
    refundedAt: null,
    subtotal: order.revenue,
    tax: 0,
    shippingCharged: 0,
    shippingLabelCost: order.shippingLabelCost,
    shippingLabelGid: order.shippingLabelGid ?? null,
    ebayFeeRate: order.ebayFeeRate,
    ebayAdsFeeRate: order.ebayAdsFeeRate,
    ebayFeesActual: order.ebayFeesActual,
    ebayAdsFeeActual: order.ebayAdsFeeActual,
    ebayFeesSyncedAt: null,
    amazonFeesActual: order.amazonFeesActual,
    amazonFeesDeferred: order.amazonFeesDeferred ?? null,
    amazonLabelCost: order.amazonLabelCost ?? null,
    amazonLabelStatus: order.amazonLabelStatus ?? null,
    amazonPostageSource: order.amazonPostageSource ?? null,
    amazonFba: order.amazonFba ?? null,
    amazonReturnLabelCost: order.amazonReturnLabelCost ?? null,
    amazonReturnLabelStatus: order.amazonReturnLabelStatus ?? null,
    amazonAdsFeeActual: null,
    amazonFeesSyncedAt: null,
    temuFeesActual: order.temuFeesActual,
    temuAdjustmentActual: order.temuAdjustmentActual,
    temuFeesSyncedAt: null,
    productCost: order.productCost,
    productCostManual: order.productCostManual,
    shippingService: null,
    shippingCarrier: null,
    trackingNumbers: order.trackingNumbers ?? [],
    trackingUrl: null,
    shipmentStatus: order.shipmentStatus ?? null,
    deliveredAt: null,
    itemCount: order.lineItems.length,
    cost: null,
    profit: null,
    platformFee: null,
    lineItems: order.lineItems.map((line, index) => ({
      id: index + 1,
      title: line.title,
      quantity: line.quantity,
      sku: line.sku,
      temuSku: line.temuSku,
      price: 0,
      productId: null,
      variantId: null,
      imageUrl: null,
      unitCost: null,
    })),
  };
}

export function planOrderFill(input: {
  order: MissingCostOrderInput;
  catalog: ReturnType<typeof buildProductCatalog>;
  productSku: string;
  index: Map<string, string>;
}): OrderFillPlan {
  const containsProduct = input.order.lineItems.some((line) =>
    lineMatchesProduct(line, input.productSku, input.index),
  );
  if (!containsProduct) {
    return {
      shopifyId: input.order.shopifyId,
      action: "skip",
      reason: "Order does not contain this product.",
    };
  }

  if (!isOnOrAfterFillCutoff(input.order.createdAt)) {
    return {
      shopifyId: input.order.shopifyId,
      action: "skip",
      reason: "Order was created before 27 June 2026.",
    };
  }

  if (input.order.productCostManual) {
    return {
      shopifyId: input.order.shopifyId,
      action: "leave-unchanged",
      reason: "Order cost was typed by hand.",
    };
  }

  if (input.order.productCost != null) {
    return {
      shopifyId: input.order.shopifyId,
      action: "leave-unchanged",
      reason: "Order already has a product cost.",
    };
  }

  const productCost = computeCompleteOrderProductCost(
    input.order.lineItems,
    input.catalog,
  );
  if (productCost == null) {
    return {
      shopifyId: input.order.shopifyId,
      action: "skip",
      reason: "Not every line on the order can be costed.",
    };
  }

  const stored = toStoredOrder({
    ...input.order,
    productCost,
  });
  const computed = withComputedFinancials(stored);

  return {
    shopifyId: input.order.shopifyId,
    action: "fill",
    reason: "Fill missing product cost.",
    productCost,
    cost: computed.cost,
    profit: computed.profit,
  };
}

export function previewMissingCostSave(input: {
  productSku: string;
  unitCost: number;
  products: Array<{
    sku: string;
    unitCost: number | null;
    defaultPostage?: number | null;
    temuSku: string | null;
  }>;
  aliases: TemuSkuAlias[];
  orders: MissingCostOrderInput[];
}): SavePreview {
  const catalogRows = input.products.map((product) => ({
    sku: product.sku,
    unitCost:
      skusClash(product.sku, input.productSku) ? input.unitCost : product.unitCost,
    defaultPostage: product.defaultPostage ?? null,
    temuSku: product.temuSku,
  }));
  const aliasRows = input.aliases.map((alias) => {
    const owner = catalogRows.find((product) =>
      skusClash(product.sku, alias.catalogSku),
    );
    return {
      sku: alias.temuSku,
      unitCost: owner?.unitCost ?? null,
      defaultPostage: owner?.defaultPostage ?? null,
      temuSku: alias.temuSku,
    };
  });
  const catalog = buildProductCatalog([...catalogRows, ...aliasRows]);
  const index = buildCatalogSkuIndex(input.products, input.aliases);

  let ordersWouldFill = 0;
  let ordersAlreadyHaveCost = 0;
  const fillShopifyIds: number[] = [];

  for (const order of input.orders) {
    const plan = planOrderFill({
      order,
      catalog,
      productSku: input.productSku,
      index,
    });
    if (plan.action === "fill") {
      ordersWouldFill += 1;
      fillShopifyIds.push(plan.shopifyId);
    } else if (plan.action === "leave-unchanged") {
      ordersAlreadyHaveCost += 1;
    }
  }

  return { ordersWouldFill, ordersAlreadyHaveCost, fillShopifyIds };
}
