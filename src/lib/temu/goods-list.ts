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
};

type GoodsListResult = {
  total?: number;
  goodsList?: Array<{
    goodsId?: number | string;
    goodsName?: string;
    outGoodsSn?: string;
    skuInfoList?: Array<{
      skuId?: number | string;
      skuSn?: string;
      outSkuSn?: string;
      extCode?: string;
      barCode?: string;
      skuBarCode?: string;
    }>;
    outSkuSnList?: string[];
  }>;
};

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
      const skuInfos = goods.skuInfoList ?? [];
      if (skuInfos.length === 0) {
        if (outGoodsSn && !seen.has(`goods:${outGoodsSn}`)) {
          seen.add(`goods:${outGoodsSn}`);
          skus.push({
            goodsId,
            goodsName,
            skuId: outGoodsSn,
            outSkuSn: null,
            outGoodsSn,
            barcode: null,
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
        skus.push({
          goodsId,
          goodsName,
          skuId,
          outSkuSn,
          outGoodsSn,
          barcode: info.barCode?.trim() || info.skuBarCode?.trim() || null,
        });
      }
      for (const extra of goods.outSkuSnList ?? []) {
        const code = extra.trim();
        if (!code || seen.has(`out:${code}`)) continue;
        seen.add(`out:${code}`);
        skus.push({
          goodsId,
          goodsName,
          skuId: `out:${code}`,
          outSkuSn: code,
          outGoodsSn,
          barcode: null,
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
