import { TemuApiError, temuCall, temuCallFlat } from "@/lib/temu/client";
import type { TemuCredentials } from "@/lib/temu/config";

export type TemuGoodsAddInput = {
  externalGoodsId: string;
  goodsName: string;
  goodsDesc?: string | null;
  categoryHint?: string | null;
  bulletPoints?: string[];
  carouselImages?: string[];
  detailImages?: string[];
  shipmentLimitDay?: number | null;
  currency: string;
  sku: {
    externalSkuId: string;
    images: string[];
    basePrice: string;
    listPrice?: string | null;
    quantity: number;
    weightGrams?: number | null;
    lengthCm?: number | null;
    widthCm?: number | null;
    heightCm?: number | null;
    barcode?: string | null;
  };
};

export type TemuGoodsAddResult = {
  goodsId: string | null;
  externalGoodsId: string | null;
};

function money(amount: string, currency: string) {
  return {
    amount: amount.trim(),
    currency: currency.trim().toUpperCase(),
  };
}

function buildRequest(input: TemuGoodsAddInput): Record<string, unknown> {
  const goodsBasic: Record<string, unknown> = {
    externalGoodsId: input.externalGoodsId.trim(),
    goodsName: input.goodsName.trim(),
    productType: 1,
  };

  const desc = input.goodsDesc?.trim();
  if (desc) goodsBasic.goodsDesc = desc;

  const cat = input.categoryHint?.trim();
  if (cat) goodsBasic.extCatName = cat;

  const bullets = (input.bulletPoints ?? [])
    .map((point) => point.trim())
    .filter(Boolean)
    .slice(0, 6);
  if (bullets.length) goodsBasic.bulletPoints = bullets;

  const carousel = (input.carouselImages ?? [])
    .map((url) => url.trim())
    .filter(Boolean)
    .slice(0, 10);
  if (carousel.length) goodsBasic.goodsCarouselImage = carousel;

  const detail = (input.detailImages ?? [])
    .map((url) => url.trim())
    .filter(Boolean)
    .slice(0, 50);
  if (detail.length) goodsBasic.detailImage = detail;

  if (
    input.shipmentLimitDay != null &&
    Number.isFinite(input.shipmentLimitDay) &&
    input.shipmentLimitDay > 0
  ) {
    goodsBasic.shipmentLimitDay = Math.round(input.shipmentLimitDay);
  }

  const images = input.sku.images.map((url) => url.trim()).filter(Boolean).slice(0, 10);
  const sku: Record<string, unknown> = {
    externalSkuId: input.sku.externalSkuId.trim(),
    images,
    quantity: Math.max(0, Math.round(input.sku.quantity)),
    price: {
      basePrice: money(input.sku.basePrice, input.currency),
    },
    packageInfo: {
      weight: String(Math.max(0, Math.round(input.sku.weightGrams ?? 100))),
      length: String(Math.max(0, Math.round(input.sku.lengthCm ?? 10))),
      width: String(Math.max(0, Math.round(input.sku.widthCm ?? 20))),
      height: String(Math.max(0, Math.round(input.sku.heightCm ?? 30))),
    },
  };

  const listPrice = input.sku.listPrice?.trim();
  if (listPrice) {
    (sku.price as Record<string, unknown>).listPrice = money(
      listPrice,
      input.currency,
    );
  }

  const barcode = input.sku.barcode?.trim();
  if (barcode) {
    const digits = barcode.replace(/\D/g, "");
    const barCodeType =
      digits.length === 12 ? "UPC" : digits.length === 13 ? "EAN" : "EAN";
    sku.barCode = {
      barCodeType,
      barCodeId: [barcode],
    };
  }

  return {
    language: "en",
    goodsBasic,
    skuList: [sku],
  };
}

function normalizeResult(result: unknown): TemuGoodsAddResult {
  if (!result || typeof result !== "object") {
    return { goodsId: null, externalGoodsId: null };
  }
  const record = result as {
    goodsId?: number | string;
    externalGoodsId?: number | string;
  };
  return {
    goodsId:
      record.goodsId == null || record.goodsId === ""
        ? null
        : String(record.goodsId),
    externalGoodsId:
      record.externalGoodsId == null || record.externalGoodsId === ""
        ? null
        : String(record.externalGoodsId),
  };
}

/**
 * Create a Temu local-mall product via Product Add API V3.
 * @see temu.local.goods.v3.add
 */
export async function addTemuGoods(
  credentials: TemuCredentials,
  input: TemuGoodsAddInput,
): Promise<TemuGoodsAddResult> {
  const externalGoodsId = input.externalGoodsId.trim();
  const goodsName = input.goodsName.trim();
  const externalSkuId = input.sku.externalSkuId.trim();
  const images = input.sku.images.map((url) => url.trim()).filter(Boolean);
  const basePrice = input.sku.basePrice.trim();

  if (!externalGoodsId) throw new TemuApiError("External goods id is required.");
  if (!goodsName) throw new TemuApiError("Product name is required.");
  if (!externalSkuId) throw new TemuApiError("External SKU id is required.");
  if (images.length === 0) throw new TemuApiError("At least one image URL is required.");
  if (!basePrice) throw new TemuApiError("Base price is required.");
  if (!input.currency.trim()) throw new TemuApiError("Currency is required.");

  const request = buildRequest(input);

  try {
    const result = await temuCall<unknown>(
      credentials,
      "temu.local.goods.v3.add",
      request,
    );
    return normalizeResult(result);
  } catch (error) {
    if (!(error instanceof TemuApiError)) throw error;
  }

  const result = await temuCallFlat<unknown>(credentials, "temu.local.goods.v3.add", {
    language: "en",
    goodsBasic: JSON.stringify(request.goodsBasic),
    skuList: JSON.stringify(request.skuList),
  });
  return normalizeResult(result);
}
