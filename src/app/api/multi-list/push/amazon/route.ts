import { NextResponse } from "next/server";

import { getStoredAmazonRefreshToken } from "@/lib/amazon/token-store";
import { createAmazonListingFromFeed } from "@/lib/multi-list/amazon-create";

export const maxDuration = 60;

type Body = {
  sku?: string;
  title?: string;
  description?: string;
  bulletPoints?: string[];
  imageUrls?: string[];
  price?: number | string;
  currency?: string;
  quantity?: number | string;
  barcode?: string;
  productType?: string;
  brand?: string;
};

export async function POST(request: Request) {
  if (!(await getStoredAmazonRefreshToken())) {
    return NextResponse.json(
      {
        ok: false,
        error: "Amazon is not connected. Authorize in Settings → Amazon SP-API.",
      },
      { status: 400 },
    );
  }

  let body: Body;
  try {
    body = (await request.json()) as Body;
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid JSON body." }, { status: 400 });
  }

  try {
    const result = await createAmazonListingFromFeed({
      sku: body.sku?.trim() || "",
      title: body.title?.trim() || "",
      description: body.description?.trim() || "",
      bulletPoints: (body.bulletPoints ?? []).map((b) => String(b).trim()).filter(Boolean),
      imageUrls: (body.imageUrls ?? []).map((url) => String(url).trim()).filter(Boolean),
      price: Number(body.price),
      currency: body.currency?.trim() || "GBP",
      quantity: Number(body.quantity) || 0,
      barcode: body.barcode?.trim() || null,
      productType: body.productType?.trim() || "PRODUCT",
      brand: body.brand?.trim() || null,
    });

    const issueText = result.issues
      .map((issue) => issue.message || issue.code)
      .filter(Boolean)
      .slice(0, 5)
      .join("; ");

    return NextResponse.json({
      ok: true,
      channel: "amazon",
      sku: result.sku,
      status: result.status,
      issues: result.issues,
      message: issueText
        ? `Amazon accepted SKU ${result.sku} (${result.status}) with issues: ${issueText}`
        : `Amazon accepted SKU ${result.sku} (${result.status}).`,
    });
  } catch (error) {
    return NextResponse.json(
      {
        ok: false,
        error: error instanceof Error ? error.message : "Amazon push failed.",
      },
      { status: 400 },
    );
  }
}
