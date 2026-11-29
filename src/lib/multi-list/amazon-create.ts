import { amazonFetch, AmazonApiError } from "@/lib/amazon/client";
import { getAmazonConfig } from "@/lib/amazon/config";
import { resolveAmazonSellerId } from "@/lib/amazon/pricing";

export type AmazonMultiListInput = {
  sku: string;
  title: string;
  description: string;
  bulletPoints: string[];
  imageUrls: string[];
  price: number;
  currency: string;
  quantity: number;
  barcode?: string | null;
  productType?: string | null;
  brand?: string | null;
};

type PutIssue = {
  code?: string;
  message?: string;
  severity?: string;
};

type PutResponse = {
  sku?: string;
  status?: string;
  issues?: PutIssue[];
};

function languageTagForMarketplace(marketplaceId: string): string {
  if (marketplaceId === "A1F83G8C2ARO7P") return "en_GB";
  return "en_GB";
}

function textAttr(value: string, marketplaceId: string, languageTag: string) {
  return [{ value, language_tag: languageTag, marketplace_id: marketplaceId }];
}

function imageAttr(url: string, marketplaceId: string) {
  return [{ media_location: url, marketplace_id: marketplaceId }];
}

/**
 * Create (or replace) an Amazon listing via Listings Items PUT.
 * Amazon may return issues requiring product-type / attribute fixes.
 */
export async function createAmazonListingFromFeed(
  input: AmazonMultiListInput,
): Promise<{ sku: string; status: string; issues: PutIssue[] }> {
  const sku = input.sku.trim();
  const title = input.title.trim();
  const price = input.price;
  const images = input.imageUrls.map((url) => url.trim()).filter(Boolean);

  if (!sku) throw new Error("SKU is required.");
  if (!title) throw new Error("Title is required.");
  if (!Number.isFinite(price) || price <= 0) {
    throw new Error("A valid price is required.");
  }
  if (images.length === 0) {
    throw new Error("At least one image URL is required.");
  }

  const { marketplaceId } = getAmazonConfig();
  const languageTag = languageTagForMarketplace(marketplaceId);
  const sellerId = await resolveAmazonSellerId(sku);
  const productType = input.productType?.trim() || "PRODUCT";
  const currency = (input.currency || "GBP").trim().toUpperCase();
  const quantity = Math.max(0, Math.round(input.quantity));

  const attributes: Record<string, unknown> = {
    condition_type: [
      {
        value: "new_new",
        marketplace_id: marketplaceId,
      },
    ],
    item_name: textAttr(title, marketplaceId, languageTag),
    product_description: textAttr(
      input.description.trim() || title,
      marketplaceId,
      languageTag,
    ),
    main_product_image_locator: imageAttr(images[0]!, marketplaceId),
    purchasable_offer: [
      {
        marketplace_id: marketplaceId,
        currency,
        our_price: [{ schedule: [{ value_with_tax: price }] }],
      },
    ],
    fulfillment_availability: [
      {
        fulfillment_channel_code: "DEFAULT",
        quantity,
        marketplace_id: marketplaceId,
      },
    ],
    supplier_declared_dg_hz_regulation: [
      { value: "not_applicable", marketplace_id: marketplaceId },
    ],
  };

  const brand = input.brand?.trim();
  if (brand) {
    attributes.brand = textAttr(brand, marketplaceId, languageTag);
  }

  const bullets = input.bulletPoints.map((b) => b.trim()).filter(Boolean).slice(0, 5);
  if (bullets.length) {
    attributes.bullet_point = bullets.map((value) => ({
      value,
      language_tag: languageTag,
      marketplace_id: marketplaceId,
    }));
  }

  for (let index = 1; index <= Math.min(8, images.length - 1); index += 1) {
    attributes[`other_product_image_locator_${index}`] = imageAttr(
      images[index]!,
      marketplaceId,
    );
  }

  const barcode = input.barcode?.trim();
  if (barcode) {
    const digits = barcode.replace(/\D/g, "");
    const type =
      digits.length === 12 ? "upc" : digits.length === 13 ? "ean" : "gtin";
    attributes.externally_assigned_product_identifier = [
      {
        type,
        value: barcode,
        marketplace_id: marketplaceId,
      },
    ];
  }

  try {
    const result = await amazonFetch<PutResponse>({
      method: "PUT",
      path: `/listings/2021-08-01/items/${encodeURIComponent(sellerId)}/${encodeURIComponent(sku)}`,
      query: {
        marketplaceIds: marketplaceId,
        issueLocale: languageTag,
      },
      body: {
        productType,
        requirements: "LISTING",
        attributes,
      },
    });

    return {
      sku,
      status: result.status || "ACCEPTED",
      issues: result.issues ?? [],
    };
  } catch (error) {
    if (error instanceof AmazonApiError) {
      throw new Error(`${error.message}: ${error.body.slice(0, 400)}`);
    }
    throw error;
  }
}
