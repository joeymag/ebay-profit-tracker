import { NextResponse } from "next/server";

import { EbayApiError } from "@/lib/ebay/errors";
import { createEbayListingFromFeed } from "@/lib/multi-list/ebay-create";

export const maxDuration = 60;

type Body = {
  sku?: string;
  title?: string;
  descriptionHtml?: string;
  imageUrls?: string[];
  price?: number | string;
  currency?: string;
  quantity?: number | string;
  categoryId?: string;
  conditionId?: number | string;
  dispatchDays?: number | string;
};

export async function POST(request: Request) {
  let body: Body;
  try {
    body = (await request.json()) as Body;
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid JSON body." }, { status: 400 });
  }

  try {
    const result = await createEbayListingFromFeed({
      sku: body.sku?.trim() || "",
      title: body.title?.trim() || "",
      descriptionHtml: body.descriptionHtml?.trim() || "",
      imageUrls: (body.imageUrls ?? []).map((url) => String(url).trim()).filter(Boolean),
      price: Number(body.price),
      currency: body.currency?.trim() || "GBP",
      quantity: Number(body.quantity) || 1,
      categoryId: body.categoryId?.trim() || "",
      conditionId: body.conditionId != null ? Number(body.conditionId) : 1000,
      dispatchDays: body.dispatchDays != null ? Number(body.dispatchDays) : 2,
    });

    return NextResponse.json({
      ok: true,
      channel: "ebay",
      itemId: result.itemId,
      message: `Pushed to eBay as item ${result.itemId}.`,
    });
  } catch (error) {
    const message =
      error instanceof EbayApiError
        ? error.message
        : error instanceof Error
          ? error.message
          : "eBay push failed.";
    return NextResponse.json({ ok: false, error: message }, { status: 400 });
  }
}
