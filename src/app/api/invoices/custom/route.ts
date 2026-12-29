import { NextResponse } from "next/server";

import { createManualInvoiceNumber } from "@/lib/orders/invoice-number";
import {
  buildInvoicePdf,
  getInvoiceCompanyNumber,
  getInvoiceVatNumber,
  type InvoiceDocumentInput,
  type InvoiceLineInput,
} from "@/lib/orders/invoice-pdf";
import { getPackSheetCompanyInfo } from "@/lib/orders/pack-sheet-company";

type CustomInvoiceBody = {
  invoiceNumber?: string;
  invoiceDate?: string;
  customerName?: string;
  customerAddress?: string;
  shipping?: number | string;
  tax?: number | string;
  currency?: string;
  notes?: string;
  lineItems?: Array<{
    title?: string;
    sku?: string;
    quantity?: number | string;
    unitPrice?: number | string;
  }>;
};

function parseMoney(value: number | string | undefined): number {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : 0;
  }
  if (typeof value === "string") {
    const cleaned = value.replace(/£/g, "").replace(/,/g, "").trim();
    const n = Number.parseFloat(cleaned);
    return Number.isFinite(n) ? n : 0;
  }
  return 0;
}

function parseQty(value: number | string | undefined): number {
  if (typeof value === "number") {
    return Number.isFinite(value) && value > 0 ? value : 0;
  }
  if (typeof value === "string") {
    const n = Number.parseFloat(value.trim());
    return Number.isFinite(n) && n > 0 ? n : 0;
  }
  return 0;
}

export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as CustomInvoiceBody | null;
  if (!body) {
    return NextResponse.json(
      { ok: false, error: "Invalid invoice payload." },
      { status: 400 },
    );
  }

  const lineItems: InvoiceLineInput[] = [];
  for (const raw of body.lineItems ?? []) {
    const title = raw.title?.trim() ?? "";
    const quantity = parseQty(raw.quantity);
    const unitPrice = parseMoney(raw.unitPrice);
    if (!title || quantity <= 0) continue;
    lineItems.push({
      title,
      quantity,
      unitPrice,
      sku: raw.sku?.trim() || null,
    });
  }

  if (lineItems.length === 0) {
    return NextResponse.json(
      {
        ok: false,
        error: "Add at least one product with a name and quantity.",
      },
      { status: 400 },
    );
  }

  const customerName = body.customerName?.trim() || "Customer";
  const addressLines = (body.customerAddress ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  let invoiceDateIso = new Date().toISOString();
  if (body.invoiceDate?.trim()) {
    const parsed = new Date(body.invoiceDate);
    if (!Number.isNaN(parsed.getTime())) {
      invoiceDateIso = parsed.toISOString();
    }
  }

  const shipping = parseMoney(body.shipping);
  const tax = parseMoney(body.tax);
  const invoiceNumber =
    body.invoiceNumber?.trim() || createManualInvoiceNumber();

  const invoice: InvoiceDocumentInput = {
    invoiceNumber,
    invoiceDateIso,
    currency: body.currency?.trim() || "GBP",
    billToLines: [customerName, ...addressLines],
    lineItems,
    shipping: shipping > 0 ? shipping : undefined,
    tax: tax > 0 ? tax : undefined,
    footerNote:
      body.notes?.trim() ||
      "Thank you for your business. This invoice is issued for your records.",
  };

  try {
    const company = await getPackSheetCompanyInfo();
    const pdfBytes = await buildInvoicePdf(invoice, {
      ...company,
      vatNumber: getInvoiceVatNumber(),
      companyNumber: getInvoiceCompanyNumber(),
    });
    const filename = `invoice-${invoiceNumber.replace(/[^\w.-]+/g, "_")}.pdf`;

    return new NextResponse(Buffer.from(pdfBytes), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="${filename}"`,
        "Cache-Control": "no-store",
        "X-Invoice-Number": invoiceNumber,
      },
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to build invoice PDF";
    return NextResponse.json({ ok: false, error: message }, { status: 502 });
  }
}
