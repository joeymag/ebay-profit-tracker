import { NextResponse } from "next/server";

import { TemuApiError } from "@/lib/temu/client";
import { addTemuGoods } from "@/lib/temu/goods-add";
import { getStoredTemuCredentials } from "@/lib/temu/token-store";

export const maxDuration = 60;

type Body = {
  sku?: string;
  title?: string;
  description?: string;
  categoryHint?: string;
  bulletPoints?: string[];
  imageUrls?: string[];
  price?: number | string;
  listPrice?: number | string;
  currency?: string;
  quantity?: number | string;
  barcode?: string;
  weightGrams?: number | string;
  lengthCm?: number | string;
  widthCm?: number | string;
  heightCm?: number | string;
  shipmentLimitDay?: number | string;
};

export async function POST(request: Request) {
  const credentials = await getStoredTemuCredentials();
  if (!credentials) {
    return NextResponse.json(
      { ok: false, error: "Temu is not connected. Add keys in Settings → Temu." },
      { status: 400 },
    );
  }

  let body: Body;
  try {
    body = (await request.json()) as Body;
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid JSON body." }, { status: 400 });
  }

  const sku = body.sku?.trim() || "";
  const images = (body.imageUrls ?? []).map((url) => String(url).trim()).filter(Boolean);
  const price = String(body.price ?? "").trim();

  try {
    const result = await addTemuGoods(credentials, {
      externalGoodsId: sku,
      goodsName: body.title?.trim() || "",
      goodsDesc: body.description?.trim() || null,
      categoryHint: body.categoryHint?.trim() || null,
      bulletPoints: (body.bulletPoints ?? []).map((b) => String(b).trim()).filter(Boolean),
      carouselImages: images,
      shipmentLimitDay: Number(body.shipmentLimitDay) || null,
      currency: body.currency?.trim() || "GBP",
      sku: {
        externalSkuId: sku,
        images,
        basePrice: price,
        listPrice: body.listPrice != null ? String(body.listPrice) : null,
        quantity: Number(body.quantity) || 0,
        weightGrams: body.weightGrams != null ? Number(body.weightGrams) : null,
        lengthCm: body.lengthCm != null ? Number(body.lengthCm) : null,
        widthCm: body.widthCm != null ? Number(body.widthCm) : null,
        heightCm: body.heightCm != null ? Number(body.heightCm) : null,
        barcode: body.barcode?.trim() || null,
      },
    });

    return NextResponse.json({
      ok: true,
      channel: "temu",
      goodsId: result.goodsId,
      message: result.goodsId
        ? `Pushed to Temu as goods ${result.goodsId}.`
        : "Temu accepted the product.",
    });
  } catch (error) {
    const message =
      error instanceof TemuApiError
        ? error.message
        : error instanceof Error
          ? error.message
          : "Temu push failed.";
    return NextResponse.json({ ok: false, error: message }, { status: 400 });
  }
}
