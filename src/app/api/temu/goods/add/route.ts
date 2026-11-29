import { NextResponse } from "next/server";

import { TemuApiError } from "@/lib/temu/client";
import { addTemuGoods } from "@/lib/temu/goods-add";
import { getStoredTemuCredentials } from "@/lib/temu/token-store";

export const maxDuration = 60;

type AddBody = {
  externalGoodsId?: string;
  goodsName?: string;
  goodsDesc?: string;
  categoryHint?: string;
  bulletPoints?: string[];
  carouselImages?: string[];
  detailImages?: string[];
  shipmentLimitDay?: number;
  currency?: string;
  sku?: {
    externalSkuId?: string;
    images?: string[];
    basePrice?: string;
    listPrice?: string;
    quantity?: number;
    weightGrams?: number;
    lengthCm?: number;
    widthCm?: number;
    heightCm?: number;
    barcode?: string;
  };
};

function linesToList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map((item) => String(item).trim()).filter(Boolean);
  }
  if (typeof value === "string") {
    return value
      .split(/\r?\n|,/)
      .map((item) => item.trim())
      .filter(Boolean);
  }
  return [];
}

export async function POST(request: Request) {
  const credentials = await getStoredTemuCredentials();
  if (!credentials) {
    return NextResponse.json(
      {
        ok: false,
        error: "Temu is not connected. Add your keys in Settings → Temu.",
      },
      { status: 400 },
    );
  }

  let body: AddBody;
  try {
    body = (await request.json()) as AddBody;
  } catch {
    return NextResponse.json(
      { ok: false, error: "Invalid JSON body." },
      { status: 400 },
    );
  }

  const skuImages = linesToList(body.sku?.images);
  const carouselImages = linesToList(body.carouselImages);
  const detailImages = linesToList(body.detailImages);
  const bulletPoints = linesToList(body.bulletPoints);

  const externalSkuId = body.sku?.externalSkuId?.trim() || "";
  const externalGoodsId =
    body.externalGoodsId?.trim() || externalSkuId || `goods-${Date.now()}`;

  try {
    const result = await addTemuGoods(credentials, {
      externalGoodsId,
      goodsName: body.goodsName?.trim() || "",
      goodsDesc: body.goodsDesc?.trim() || null,
      categoryHint: body.categoryHint?.trim() || null,
      bulletPoints,
      carouselImages:
        carouselImages.length > 0 ? carouselImages : skuImages.slice(0, 10),
      detailImages,
      shipmentLimitDay: body.shipmentLimitDay ?? null,
      currency: body.currency?.trim() || "GBP",
      sku: {
        externalSkuId,
        images: skuImages,
        basePrice: body.sku?.basePrice?.trim() || "",
        listPrice: body.sku?.listPrice?.trim() || null,
        quantity: Number(body.sku?.quantity ?? 0),
        weightGrams: body.sku?.weightGrams ?? null,
        lengthCm: body.sku?.lengthCm ?? null,
        widthCm: body.sku?.widthCm ?? null,
        heightCm: body.sku?.heightCm ?? null,
        barcode: body.sku?.barcode?.trim() || null,
      },
    });

    return NextResponse.json({
      ok: true,
      goodsId: result.goodsId,
      externalGoodsId: result.externalGoodsId,
      message: result.goodsId
        ? `Created Temu goods ${result.goodsId}. It may still need review before it goes live.`
        : "Temu accepted the product.",
    });
  } catch (error) {
    const message =
      error instanceof TemuApiError
        ? error.message
        : error instanceof Error
          ? error.message
          : "Could not add product to Temu.";
    return NextResponse.json({ ok: false, error: message }, { status: 400 });
  }
}
