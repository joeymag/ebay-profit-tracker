import { NextResponse } from "next/server";

import { buildProductLabelPdf } from "@/lib/labels/product-label-pdf";

export const maxDuration = 30;

function filenameFromText(text: string) {
  const slug = text
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);
  return `product-label-${slug || "label"}.pdf`;
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const text = searchParams.get("text")?.trim() ?? "";
  const copiesRaw = Number.parseInt(searchParams.get("copies") ?? "1", 10);
  const copies = Number.isFinite(copiesRaw) ? copiesRaw : 1;

  if (!text) {
    return NextResponse.json(
      { ok: false, error: "Product text is required." },
      { status: 400 },
    );
  }

  try {
    const pdfBytes = await buildProductLabelPdf({
      productText: text,
      copies,
    });

    return new NextResponse(Buffer.from(pdfBytes), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="${filenameFromText(text)}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Could not build product label.";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
