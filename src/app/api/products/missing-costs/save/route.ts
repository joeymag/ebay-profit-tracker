import { NextResponse } from "next/server";

import {
  isLocalPreviewWriteBlocked,
  LOCAL_PREVIEW_WRITE_BLOCK_MESSAGE,
} from "@/lib/local-preview/write-guard";
import { parseCostInput } from "@/lib/products/missing-costs";
import { saveMissingCost } from "@/lib/products/missing-costs-save";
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

  let body: { sku?: string; unitCost?: string | number };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid JSON body" }, { status: 400 });
  }

  const sku = body.sku?.trim() ?? "";
  if (!sku) {
    return NextResponse.json({ ok: false, error: "SKU is required." }, { status: 400 });
  }

  const parsed =
    typeof body.unitCost === "number"
      ? parseCostInput(String(body.unitCost))
      : parseCostInput(String(body.unitCost ?? ""));
  if (!parsed.ok) {
    return NextResponse.json({ ok: false, error: parsed.error }, { status: 400 });
  }

  try {
    const result = await saveMissingCost({ sku, unitCost: parsed.value });
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to save cost";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
