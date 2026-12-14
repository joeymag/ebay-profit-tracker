import { amazonFetch, AmazonApiError } from "@/lib/amazon/client";
import { getAmazonConfig } from "@/lib/amazon/config";
import { resolveAmazonSellerId } from "@/lib/amazon/pricing";
import { getStoredAmazonRefreshToken } from "@/lib/amazon/token-store";
import { ebayInventoryFetch } from "@/lib/ebay/inventory-client";
import { getStoredEbayRefreshToken } from "@/lib/ebay/token-store";
import {
  ebayTradingCall,
  escapeXml,
  extractXmlTag,
} from "@/lib/ebay/trading-client";
import { EbayApiError } from "@/lib/ebay/errors";
import { createSupabaseAdmin } from "@/lib/supabase/client";
import { isSupabaseConfigured } from "@/lib/supabase/config";

export type MarketplaceQuantityResult = {
  channel: "eBay" | "Amazon";
  updated: boolean;
  skipped: boolean;
  message: string;
};

type EbayListingLookup = {
  listingId: string | null;
  offerId: string | null;
};

type InventoryBulkResponse = {
  responses?: Array<{
    statusCode?: number;
    errors?: Array<{ message?: string; errorId?: number }>;
  }>;
};

function errorText(error: unknown): string {
  if (error instanceof EbayApiError) {
    return (
      extractXmlTag(error.body ?? "", "ShortMessage") ??
      error.message
    ).slice(0, 240);
  }
  if (error instanceof AmazonApiError) {
    return error.message.slice(0, 240);
  }
  if (error instanceof Error) return error.message.slice(0, 240);
  return "Could not update listing quantity.";
}

async function lookupEbayListingBySku(sku: string): Promise<EbayListingLookup> {
  if (!isSupabaseConfigured()) {
    return { listingId: null, offerId: null };
  }

  try {
    const supabase = createSupabaseAdmin();
    const { data } = await supabase
      .from("ebay_live_listings")
      .select("listing_id, offer_id")
      .eq("sku", sku)
      .order("synced_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    return {
      listingId: data?.listing_id?.trim() || null,
      offerId: data?.offer_id?.trim() || null,
    };
  } catch {
    return { listingId: null, offerId: null };
  }
}

async function rememberEbayListingQuantity(sku: string, quantity: number) {
  if (!isSupabaseConfigured()) return;
  try {
    const supabase = createSupabaseAdmin();
    await supabase
      .from("ebay_live_listings")
      .update({ quantity })
      .eq("sku", sku);
  } catch {
    // Best-effort local cache only.
  }
}

async function pushEbayInventoryQuantity(
  sku: string,
  quantity: number,
): Promise<boolean> {
  const data = await ebayInventoryFetch<InventoryBulkResponse>(
    "/bulk_update_price_quantity",
    {
      method: "POST",
      body: JSON.stringify({
        requests: [
          {
            sku,
            shipToLocationAvailability: { quantity },
          },
        ],
      }),
    },
  );

  const response = data.responses?.[0];
  if (!response) {
    return false;
  }
  const status = response.statusCode ?? 0;
  if (status < 200 || status >= 300) {
    const detail = response.errors?.[0]?.message?.trim();
    throw new Error(detail || `eBay Inventory API returned ${status}.`);
  }
  if (response.errors?.length) {
    throw new Error(
      response.errors[0]?.message?.trim() || "eBay Inventory API returned errors.",
    );
  }
  return true;
}

async function resolveEbayItemId(
  sku: string,
  knownListingId: string | null,
): Promise<string> {
  if (knownListingId) {
    return knownListingId;
  }

  const xml = await ebayTradingCall(
    "GetItem",
    `<SKU>${escapeXml(sku)}</SKU>
<OutputSelector>Item.ItemID</OutputSelector>
<OutputSelector>Item.SKU</OutputSelector>
<OutputSelector>Item.Variations.Variation.SKU</OutputSelector>`,
  );
  const itemId = extractXmlTag(xml, "ItemID");
  if (!itemId) {
    throw new Error(`No eBay listing found for SKU ${sku}.`);
  }
  return itemId;
}

async function pushEbayTradingQuantity(
  sku: string,
  quantity: number,
  knownListingId: string | null,
): Promise<void> {
  const itemId = await resolveEbayItemId(sku, knownListingId);

  // Prefer ItemID for single-SKU Trading listings. Include SKU as well so
  // variation listings still match when the same ItemID hosts several SKUs.
  await ebayTradingCall(
    "ReviseInventoryStatus",
    `<InventoryStatus>
  <ItemID>${escapeXml(itemId)}</ItemID>
  <SKU>${escapeXml(sku)}</SKU>
  <Quantity>${quantity}</Quantity>
</InventoryStatus>`,
  );
}

async function pushEbayQuantity(
  sku: string,
  quantity: number,
): Promise<MarketplaceQuantityResult> {
  if (!(await getStoredEbayRefreshToken())) {
    return {
      channel: "eBay",
      updated: false,
      skipped: true,
      message: "eBay is not connected.",
    };
  }

  const listing = await lookupEbayListingBySku(sku);
  const tradingListing = Boolean(listing.listingId && !listing.offerId);

  let inventoryUpdated = false;
  let inventoryError = "";
  // Inventory API only applies to listings managed through Inventory/Offers.
  // Classic Trading listings (no offer_id) must be revised via Trading API.
  if (!tradingListing) {
    try {
      inventoryUpdated = await pushEbayInventoryQuantity(sku, quantity);
    } catch (error) {
      inventoryError = errorText(error);
    }
  }

  let tradingUpdated = false;
  let tradingError = "";
  try {
    await pushEbayTradingQuantity(sku, quantity, listing.listingId);
    tradingUpdated = true;
  } catch (error) {
    tradingError = errorText(error);
  }

  if (tradingUpdated || (!tradingListing && inventoryUpdated)) {
    await rememberEbayListingQuantity(sku, quantity);
    return {
      channel: "eBay",
      updated: true,
      skipped: false,
      message: tradingUpdated
        ? listing.listingId
          ? `eBay listing ${listing.listingId} quantity updated.`
          : "eBay listing quantity updated."
        : "eBay Inventory quantity updated.",
    };
  }

  const missing = /not found|invalid sku|does not exist|no eBay listing|404/i.test(
    `${tradingError} ${inventoryError}`,
  );
  return {
    channel: "eBay",
    updated: false,
    skipped: missing,
    message: missing
      ? `No eBay listing found for SKU ${sku}.`
      : tradingError || inventoryError || `No eBay listing found for SKU ${sku}.`,
  };
}

type AmazonListingItem = {
  fulfillmentAvailability?: Array<{
    fulfillmentChannelCode?: string;
    quantity?: number;
  }>;
};

async function pushAmazonQuantity(
  sku: string,
  quantity: number,
): Promise<MarketplaceQuantityResult> {
  if (!getAmazonConfig().isConfigured || !(await getStoredAmazonRefreshToken())) {
    return {
      channel: "Amazon",
      updated: false,
      skipped: true,
      message: "Amazon is not connected.",
    };
  }

  try {
    const { marketplaceId } = getAmazonConfig();
    const sellerId = await resolveAmazonSellerId(sku);
    const encodedSeller = encodeURIComponent(sellerId);
    const encodedSku = encodeURIComponent(sku);
    const current = await amazonFetch<AmazonListingItem>({
      path: `/listings/2021-08-01/items/${encodedSeller}/${encodedSku}`,
      query: {
        marketplaceIds: marketplaceId,
        includedData: "fulfillmentAvailability",
      },
    });

    const channels = current.fulfillmentAvailability ?? [];
    const merchantFulfilled = channels.some(
      (row) => (row.fulfillmentChannelCode ?? "DEFAULT") === "DEFAULT",
    );
    if (channels.length > 0 && !merchantFulfilled) {
      return {
        channel: "Amazon",
        updated: false,
        skipped: true,
        message: "Amazon fulfils this SKU, so the quantity stays with Amazon.",
      };
    }

    await amazonFetch({
      method: "PATCH",
      path: `/listings/2021-08-01/items/${encodedSeller}/${encodedSku}`,
      query: { marketplaceIds: marketplaceId },
      body: {
        productType: "PRODUCT",
        patches: [
          {
            op: "replace",
            path: "/attributes/fulfillment_availability",
            value: [
              {
                fulfillment_channel_code: "DEFAULT",
                quantity,
              },
            ],
          },
        ],
      },
    });

    return {
      channel: "Amazon",
      updated: true,
      skipped: false,
      message: "Amazon listing quantity updated.",
    };
  } catch (error) {
    const message = errorText(error);
    const noListing = /404|not found/i.test(message);
    return {
      channel: "Amazon",
      updated: false,
      skipped: noListing,
      message: noListing ? `No Amazon listing found for SKU ${sku}.` : message,
    };
  }
}

export async function pushMarketplaceListingQuantity(
  sku: string,
  quantity: number,
): Promise<MarketplaceQuantityResult[]> {
  const [ebay, amazon] = await Promise.all([
    pushEbayQuantity(sku, quantity),
    pushAmazonQuantity(sku, quantity),
  ]);
  return [ebay, amazon];
}

export function summarizeMarketplacePush(
  results: MarketplaceQuantityResult[],
): string {
  const updated = results.filter((result) => result.updated).map((result) => result.channel);
  const notes = results
    .filter((result) => !result.updated && !/not connected/i.test(result.message))
    .map((result) => `${result.channel}: ${result.message}`);
  const parts: string[] = [];
  if (updated.length > 0) {
    parts.push(`Listing quantity updated on ${updated.join(" and ")}.`);
  }
  parts.push(...notes);
  return parts.join(" ");
}
