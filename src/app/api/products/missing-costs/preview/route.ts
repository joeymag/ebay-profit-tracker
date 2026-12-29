import { NextResponse } from "next/server";

import { previewMissingCostSaveForSku } from "@/lib/products/missing-costs-save";
import { isSupabaseConfigured } from "@/lib/supabase/config";

export async function GET(request: Request) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      { ok: false, error: "Products require Supabase configuration." },
      { status: 400 },
    );
  }

  const url = new URL(request.url);
  const sku = url.searchParams.get("sku")?.trim() ?? "";
  const unitCost = url.searchParams.get("unitCost") ?? "";
  if (!sku) {
    return NextResponse.json({ ok: false, error: "SKU is required." }, { status: 400 });
  }

  try {
    const preview = await previewMissingCostSaveForSku(sku, unitCost);
    return NextResponse.json({ ok: true, preview });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to preview save";
    return NextResponse.json({ ok: false, error: message }, { status: 400 });
  }
}
