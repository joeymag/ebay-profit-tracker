import { NextResponse } from "next/server";

import { isTemuQbPostingEnabled } from "@/lib/quickbooks/temu-posting-switch";
import { importTemuSettlementCsv } from "@/lib/temu/import-settlement";

export const maxDuration = 60;

export async function POST(request: Request) {
  try {
    const form = await request.formData();
    const file = (form as unknown as globalThis.FormData).get("file");
    if (!(file instanceof File)) {
      return NextResponse.json(
        { ok: false, error: "Choose a Temu Finance transactions CSV." },
        { status: 400 },
      );
    }
    const csvText = await file.text();
    const result = await importTemuSettlementCsv({
      csvText,
      sourceFile: file.name || "temu-settlement.csv",
    });
    return NextResponse.json({
      ok: true,
      ...result,
      quickbooksPosting: isTemuQbPostingEnabled() ? "not-run" : "refused",
      temuQbPostingEnabled: isTemuQbPostingEnabled(),
    });
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "Could not import the Temu settlement CSV.";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
