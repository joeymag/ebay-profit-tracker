import { NextResponse } from "next/server";

import {
  isLocalPreviewWriteBlocked,
  LOCAL_PREVIEW_WRITE_BLOCK_MESSAGE,
} from "@/lib/local-preview/write-guard";
import { parseCostInput } from "@/lib/products/missing-costs";
import { addCatalogProduct } from "@/lib/products/missing-costs-save";
import { isSupabaseConfigured } from "@/lib/supabase/config";

export async function POST(request: Request) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      { ok: false, error: "Products require Supabase configuration." },
      { status: 400 },
    );
  }

  if (isLocalPreviewWriteBlocked()) {
    return NextResponse.json(
      { ok: false, error: LOCAL_PREVIEW_WRITE_BLOCK_MESSAGE },
      { status: 403 },
    );
  }

  let body: {
    sku?: string;
    title?: string;
    unitCost?: string | number;
    supplierCode?: string | null;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed =
    typeof body.unitCost === "number"
      ? parseCostInput(String(body.unitCost))
      : parseCostInput(String(body.unitCost ?? ""));
  if (!parsed.ok) {
    return NextResponse.json({ ok: false, error: parsed.error }, { status: 400 });
  }

  try {
    const product = await addCatalogProduct({
      sku: body.sku ?? "",
      title: body.title ?? "",
      unitCost: parsed.value,
      supplierCode: body.supplierCode,
    });
    return NextResponse.json({ ok: true, product });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to add product";
    const status = /already exists|clashes/i.test(message) ? 409 : 400;
    return NextResponse.json({ ok: false, error: message }, { status });
  }
}
