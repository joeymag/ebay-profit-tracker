import { NextResponse } from "next/server";

import { listMissingCostRows } from "@/lib/products/missing-costs-store";
import { isSupabaseConfigured } from "@/lib/supabase/config";

export async function GET() {
  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      { ok: false, error: "Products require Supabase configuration." },
      { status: 400 },
    );
  }

  try {
    const result = await listMissingCostRows();
    return NextResponse.json({
      ok: true,
      rows: result.rows,
      supplierCodeAvailable: result.supplierCodeAvailable,
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to load missing costs";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
