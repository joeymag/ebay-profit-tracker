import { NextResponse } from "next/server";

import { TemuApiError } from "@/lib/temu/client";
import { fetchTemuListedSellerCodes } from "@/lib/temu/goods-list";
import { getStoredTemuCredentials } from "@/lib/temu/token-store";

export const maxDuration = 60;

export async function GET() {
  const credentials = await getStoredTemuCredentials();
  if (!credentials) {
    return NextResponse.json(
      {
        ok: false,
        error: "Temu is not connected. Add keys in Settings → Temu.",
      },
      { status: 400 },
    );
  }

  try {
    const codes = await fetchTemuListedSellerCodes(credentials);
    return NextResponse.json({ ok: true, codes, count: codes.length });
  } catch (error) {
    const message =
      error instanceof TemuApiError
        ? error.message
        : error instanceof Error
          ? error.message
          : "Could not load Temu listings.";
    return NextResponse.json({ ok: false, error: message }, { status: 400 });
  }
}
