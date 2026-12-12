import { temuCall, temuCallFlat, temuCallValues, TemuApiError } from "@/lib/temu/client";
import type { TemuCredentials } from "@/lib/temu/config";

export type TemuGoodsSku = {
  goodsId: string | null;
  goodsName: string | null;
  /** Temu marketplace SKU id (matches order "Temu item sku id"). */
  skuId: string;
  /** Seller external SKU / barcode when set on Temu. */
  outSkuSn: string | null;
  /** Seller goods id sent when the product was created. */
  outGoodsSn: string | null;
  barcode: string | null;
  /** Selling price in major currency units, when Temu returned one. */
  price: number | null;
  currency: string | null;
  imageUrl: string | null;
  specName: string | null;
  /** True when skuId is Temu's marketplace SKU, not a seller code stand-in. */
  marketplaceSku: boolean;
};

type TemuMoney =
  | string
  | number
  | { amount?: string | number | null; currency?: string | null };

type GoodsSkuInfo = {
  skuId?: number | string;
  skuSn?: string;
  outSkuSn?: string;
  extCode?: string;
  barCode?: string;
  skuBarCode?: string;
  price?: TemuMoney;
  retailPrice?: TemuMoney;
  listPrice?: TemuMoney;
  basePrice?: TemuMoney;
};

type GoodsListItem = {
  goodsId?: number | string;
  goodsName?: string;
  specName?: string;
  thumbUrl?: string;
  outGoodsSn?: string;
  currency?: string;
  price?: TemuMoney;
  retailPrice?: TemuMoney;
  listPrice?: TemuMoney;
  marketPrice?: TemuMoney;
  skuInfoList?: GoodsSkuInfo[];
  outSkuSnList?: string[];
};

type GoodsListResult = {
  total?: number;
  goodsList?: GoodsListItem[];
};

function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Decimal selling prices. Integer market prices from Temu are minor units. */
function parseTemuAmount(
  value: TemuMoney | null | undefined,
  options?: { minorUnits?: boolean },
): number | null {
  if (value == null || value === "") return null;
  if (typeof value === "object") {
    return parseTemuAmount(value.amount ?? null, options);
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const hasDecimal = /[.,]\d/.test(trimmed);
    const parsed = Number(trimmed.replace(/,/g, ""));
    if (!Number.isFinite(parsed)) return null;
    if (options?.minorUnits && !hasDecimal && Number.isInteger(parsed)) {
      return roundMoney(parsed / 100);
    }
    return roundMoney(parsed);
  }
  if (!Number.isFinite(value)) return null;
  if (options?.minorUnits && Number.isInteger(value)) {
    return roundMoney(value / 100);
  }
  return roundMoney(value);
}

function currencyOf(value: TemuMoney | null | undefined): string | null {
  if (!value || typeof value !== "object") return null;
  const currency = value.currency?.trim().toUpperCase();
  return currency || null;
}

function listingPrice(goods: GoodsListItem, sku: GoodsSkuInfo | null): {
  price: number | null;
  currency: string | null;
} {
  const price =
    parseTemuAmount(sku?.retailPrice) ??
    parseTemuAmount(sku?.price) ??
    parseTemuAmount(sku?.basePrice) ??
    parseTemuAmount(goods.retailPrice) ??
    parseTemuAmount(goods.price) ??
    parseTemuAmount(sku?.listPrice) ??
    parseTemuAmount(goods.listPrice) ??
    parseTemuAmount(goods.marketPrice, { minorUnits: true });
  const currency =
    currencyOf(sku?.retailPrice) ??
    currencyOf(sku?.price) ??
    currencyOf(sku?.basePrice) ??
    currencyOf(goods.retailPrice) ??
    currencyOf(goods.price) ??
    currencyOf(goods.listPrice) ??
    goods.currency?.trim().toUpperCase() ??
    null;
  return { price, currency };
}

async function queryGoodsPage(
  credentials: TemuCredentials,
  pageNo: number,
  pageSize: number,
  goodsStatusFilterType = 1,
): Promise<GoodsListResult> {
  const fields = {
    pageNo,
    pageSize,
    goodsStatusFilterType,
  };

  try {
    return await temuCallValues<GoodsListResult>(
      credentials,
      "bg.local.goods.list.query",
      fields,
    );
  } catch (error) {
    if (!(error instanceof TemuApiError)) throw error;
  }

  try {
    return await temuCallFlat<GoodsListResult>(credentials, "bg.local.goods.list.query", {
      pageNo: String(pageNo),
      pageSize: String(pageSize),
      goodsStatusFilterType: String(goodsStatusFilterType),
    });
  } catch (error) {
    if (!(error instanceof TemuApiError)) throw error;
  }

  return temuCall<GoodsListResult>(credentials, "bg.local.goods.list.query", fields);
}

/**
 * List local Temu goods/SKUs for catalog linking (EU/UK local mall).
 */
export async function fetchTemuGoodsSkus(
  credentials: TemuCredentials,
  options?: { maxPages?: number; goodsStatusFilterType?: number },
): Promise<TemuGoodsSku[]> {
  const maxPages = Math.min(Math.max(options?.maxPages ?? 20, 1), 50);
  const goodsStatusFilterType = options?.goodsStatusFilterType ?? 1;
  const pageSize = 100;
  const skus: TemuGoodsSku[] = [];
  const seen = new Set<string>();

  for (let pageNo = 1; pageNo <= maxPages; pageNo += 1) {
    const result = await queryGoodsPage(
      credentials,
      pageNo,
      pageSize,
      goodsStatusFilterType,
    );
    const batch = result.goodsList ?? [];
    for (const goods of batch) {
      const goodsId =
        goods.goodsId == null || goods.goodsId === ""
          ? null
          : String(goods.goodsId);
      const goodsName = goods.goodsName?.trim() || null;
      const outGoodsSn = goods.outGoodsSn?.trim() || null;
      const specName = goods.specName?.trim() || null;
      const imageUrl = goods.thumbUrl?.trim() || null;
      const skuInfos = goods.skuInfoList ?? [];
      if (skuInfos.length === 0) {
        if (outGoodsSn && !seen.has(`goods:${outGoodsSn}`)) {
          seen.add(`goods:${outGoodsSn}`);
          const priced = listingPrice(goods, null);
          skus.push({
            goodsId,
            goodsName,
            skuId: outGoodsSn,
            outSkuSn: null,
            outGoodsSn,
            barcode: null,
            price: priced.price,
            currency: priced.currency,
            imageUrl,
            specName,
            marketplaceSku: false,
          });
        }
        continue;
      }
      for (const info of skuInfos) {
        const skuId =
          info.skuId == null || info.skuId === "" ? "" : String(info.skuId).trim();
        if (!skuId || seen.has(skuId)) continue;
        seen.add(skuId);
        const outSkuSn =
          info.outSkuSn?.trim() ||
          info.extCode?.trim() ||
          info.skuSn?.trim() ||
          null;
        const priced = listingPrice(goods, info);
        skus.push({
          goodsId,
          goodsName,
          skuId,
          outSkuSn,
          outGoodsSn,
          barcode: info.barCode?.trim() || info.skuBarCode?.trim() || null,
          price: priced.price,
          currency: priced.currency,
          imageUrl,
          specName,
          marketplaceSku: true,
        });
      }
      for (const extra of goods.outSkuSnList ?? []) {
        const code = extra.trim();
        if (!code || seen.has(`out:${code}`)) continue;
        seen.add(`out:${code}`);
        const priced = listingPrice(goods, null);
        skus.push({
          goodsId,
          goodsName,
          skuId: `out:${code}`,
          outSkuSn: code,
          outGoodsSn,
          barcode: null,
          price: priced.price,
          currency: priced.currency,
          imageUrl,
          specName,
          marketplaceSku: false,
        });
      }
    }
    if (batch.length < pageSize) break;
  }

  return skus;
}

function addCode(codes: Set<string>, value: string | null | undefined) {
  const trimmed = value?.trim();
  if (trimmed) codes.add(trimmed);
}

/**
 * Seller codes already used on Temu (external SKU, goods id, barcode).
 * Includes on-sale goods and, when the API allows, unpublished goods.
 */
export async function fetchTemuListedSellerCodes(
  credentials: TemuCredentials,
): Promise<string[]> {
  const codes = new Set<string>();
  for (const status of [1, 4, 2]) {
    try {
      const skus = await fetchTemuGoodsSkus(credentials, {
        maxPages: 40,
        goodsStatusFilterType: status,
      });
      for (const sku of skus) {
        addCode(codes, sku.outSkuSn);
        addCode(codes, sku.outGoodsSn);
        addCode(codes, sku.barcode);
      }
    } catch (error) {
      if (status === 1) throw error;
    }
  }
  return [...codes];
}
