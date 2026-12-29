import fs from "fs/promises";
import path from "path";

import {
  PDFDocument,
  StandardFonts,
  rgb,
  type PDFFont,
  type PDFImage,
  type PDFPage,
} from "pdf-lib";

import { getSalesChannel } from "@/lib/orders/channel";
import { resolveLineItemSkuForDisplay } from "@/lib/orders/line-item-sku";
import type { PackSheetCompanyInfo } from "@/lib/orders/pack-sheet-company";
import { formatShippingAddressLines } from "@/lib/orders/shipping-address";
import type { StoredOrder } from "@/lib/orders/types";

export { createManualInvoiceNumber } from "@/lib/orders/invoice-number";

function mm(value: number): number {
  return (value * 72) / 25.4;
}

const PAGE_WIDTH = mm(210);
const PAGE_HEIGHT = mm(297);
const MARGIN_X = mm(18);
const MARGIN_TOP = mm(16);
const MARGIN_BOTTOM = mm(18);
const CONTENT_RIGHT = PAGE_WIDTH - MARGIN_X;

const INK = rgb(0.12, 0.12, 0.12);
const MUTED = rgb(0.42, 0.42, 0.42);
const RULE = rgb(0.86, 0.86, 0.86);
const BAND = rgb(0.96, 0.96, 0.96);
const ACCENT = rgb(0.957, 0.478, 0.071); // tstrade orange #F47A12

function wrapText(
  text: string,
  font: PDFFont,
  fontSize: number,
  maxWidth: number,
): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) {
    return [""];
  }

  const lines: string[] = [];
  let current = words[0]!;

  for (let i = 1; i < words.length; i += 1) {
    const next = `${current} ${words[i]}`;
    if (font.widthOfTextAtSize(next, fontSize) <= maxWidth) {
      current = next;
    } else {
      lines.push(current);
      current = words[i]!;
    }
  }
  lines.push(current);
  return lines;
}

function formatMoney(amount: number, currency: string): string {
  try {
    return new Intl.NumberFormat("en-GB", {
      style: "currency",
      currency: currency || "GBP",
    }).format(amount);
  } catch {
    return `${currency} ${amount.toFixed(2)}`;
  }
}

function formatDate(iso: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
  }).format(new Date(iso));
}

function drawRightText(
  page: PDFPage,
  text: string,
  xRight: number,
  y: number,
  size: number,
  font: PDFFont,
  color = INK,
) {
  const width = font.widthOfTextAtSize(text, size);
  page.drawText(text, {
    x: xRight - width,
    y,
    size,
    font,
    color,
  });
}

async function loadLogoBytes(): Promise<Uint8Array | null> {
  const candidates = [
    path.join(
      /*turbopackIgnore: true*/ process.cwd(),
      "public",
      "brand",
      "tstrade-logo-print-black.png",
    ),
    path.join(
      /*turbopackIgnore: true*/ process.cwd(),
      "public",
      "brand",
      "tstrade-logo.png",
    ),
  ];

  for (const filePath of candidates) {
    try {
      const bytes = new Uint8Array(await fs.readFile(filePath));
      if (bytes.length >= 8) {
        return bytes;
      }
    } catch {
      // Try the next candidate.
    }
  }

  try {
    const response = await fetch(
      "https://tstrade.co.uk/cdn/shop/t/3/assets/tstrade-logo.png",
      { cache: "force-cache" },
    );
    if (!response.ok) {
      return null;
    }
    return new Uint8Array(await response.arrayBuffer());
  } catch {
    return null;
  }
}

export type InvoiceCompanyInfo = PackSheetCompanyInfo & {
  vatNumber: string | null;
  companyNumber: string | null;
};

const DEFAULT_INVOICE_VAT_NUMBER = "GB 497636431";

export function getInvoiceVatNumber(): string | null {
  const value = process.env.INVOICE_VAT_NUMBER?.trim();
  return value || DEFAULT_INVOICE_VAT_NUMBER;
}

const DEFAULT_INVOICE_COMPANY_NUMBER = "17304649";

export function getInvoiceCompanyNumber(): string | null {
  const value = process.env.INVOICE_COMPANY_NUMBER?.trim();
  return value || DEFAULT_INVOICE_COMPANY_NUMBER;
}

export type InvoiceLineInput = {
  title: string;
  quantity: number;
  unitPrice: number;
  sku?: string | null;
};

export type InvoiceDocumentInput = {
  invoiceNumber: string;
  invoiceDateIso: string;
  currency: string;
  billToLines: string[];
  lineItems: InvoiceLineInput[];
  shipping?: number;
  tax?: number;
  metaRows?: Array<{ label: string; value: string }>;
  footerNote?: string;
};

type Fonts = { regular: PDFFont; bold: PDFFont };

function drawFooter(
  page: PDFPage,
  fonts: Fonts,
  company: InvoiceCompanyInfo,
  pageIndex: number,
  pageCount: number,
) {
  const y = MARGIN_BOTTOM - mm(2);
  page.drawLine({
    start: { x: MARGIN_X, y: y + mm(8) },
    end: { x: CONTENT_RIGHT, y: y + mm(8) },
    thickness: 0.6,
    color: RULE,
  });

  const site = company.website?.replace(/^https?:\/\//, "") || "tstrade.co.uk";
  const legalBits = [
    company.vatNumber ? `VAT ${company.vatNumber}` : null,
    company.companyNumber ? `Company No. ${company.companyNumber}` : null,
  ].filter((bit): bit is string => Boolean(bit));
  const leftFooter = [site, ...legalBits].join("  ·  ");

  page.drawText(leftFooter, {
    x: MARGIN_X,
    y,
    size: 7.5,
    font: fonts.regular,
    color: MUTED,
  });

  const pageLabel = `Page ${pageIndex} of ${pageCount}`;
  drawRightText(page, pageLabel, CONTENT_RIGHT, y, 8, fonts.regular, MUTED);
}

/**
 * Shared A4 invoice layout used by order invoices and manual invoices.
 */
export async function buildInvoicePdf(
  invoice: InvoiceDocumentInput,
  company: InvoiceCompanyInfo,
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const fonts: Fonts = {
    regular: await doc.embedFont(StandardFonts.Helvetica),
    bold: await doc.embedFont(StandardFonts.HelveticaBold),
  };

  let logo: PDFImage | null = null;
  const logoBytes = await loadLogoBytes();
  if (logoBytes) {
    try {
      logo = await doc.embedPng(logoBytes);
    } catch {
      logo = null;
    }
  }

  const companyName = company.name?.trim() || "tstrade";
  const websiteDisplay =
    company.website?.replace(/^https?:\/\//, "") || "tstrade.co.uk";
  const currency = invoice.currency || "GBP";

  const metaRows: Array<{ label: string; value: string }> = [
    { label: "Invoice no.", value: invoice.invoiceNumber },
    { label: "Invoice date", value: formatDate(invoice.invoiceDateIso) },
    ...(invoice.metaRows ?? []),
  ];

  const shipLines =
    invoice.billToLines.length > 0
      ? invoice.billToLines
      : ["Customer"];

  const colQty = MARGIN_X + mm(2);
  const colSku = MARGIN_X + mm(14);
  const colItem = MARGIN_X + mm(48);
  const colUnit = CONTENT_RIGHT - mm(52);
  const colTotal = CONTENT_RIGHT - mm(2);
  const itemWidth = colUnit - colItem - mm(4);

  type LineRow = {
    qty: string;
    sku: string;
    titleLines: string[];
    unit: string;
    lineTotal: string;
    height: number;
    amount: number;
  };

  const lineRows: LineRow[] = invoice.lineItems.map((item) => {
    const titleLines = wrapText(item.title, fonts.regular, 9, itemWidth).slice(
      0,
      3,
    );
    const amount = item.unitPrice * item.quantity;
    return {
      qty: String(item.quantity),
      sku: (item.sku?.trim() || "—").slice(0, 24),
      titleLines,
      unit: formatMoney(item.unitPrice, currency),
      lineTotal: formatMoney(amount, currency),
      height: Math.max(16, titleLines.length * 11 + 8),
      amount,
    };
  });

  const linesSubtotal = lineRows.reduce((sum, row) => sum + row.amount, 0);
  const shipping = invoice.shipping ?? 0;
  const tax = invoice.tax ?? 0;
  const total = linesSubtotal + shipping + tax;

  const totals: Array<{ label: string; value: string; bold?: boolean }> = [];
  const hasExtras = shipping > 0 || tax > 0;
  if (hasExtras) {
    totals.push({
      label: "Subtotal",
      value: formatMoney(linesSubtotal, currency),
    });
    if (shipping > 0) {
      totals.push({
        label: "Shipping",
        value: formatMoney(shipping, currency),
      });
    }
    if (tax > 0) {
      totals.push({
        label: "Tax / VAT",
        value: formatMoney(tax, currency),
      });
    }
  }
  totals.push({
    label: "Total",
    value: formatMoney(total, currency),
    bold: true,
  });

  const pages: PDFPage[] = [];
  const ensurePage = () => {
    const page = doc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
    pages.push(page);
    return page;
  };

  let page = ensurePage();
  let y = PAGE_HEIGHT - MARGIN_TOP;

  page.drawRectangle({
    x: 0,
    y: PAGE_HEIGHT - mm(3.5),
    width: PAGE_WIDTH,
    height: mm(3.5),
    color: ACCENT,
  });

  const logoMaxW = mm(48);
  const logoMaxH = mm(16);
  let headerBottom = y;

  if (logo) {
    const scale = Math.min(logoMaxW / logo.width, logoMaxH / logo.height);
    const logoW = logo.width * scale;
    const logoH = logo.height * scale;
    page.drawImage(logo, {
      x: MARGIN_X,
      y: y - logoH,
      width: logoW,
      height: logoH,
    });
    headerBottom = Math.min(headerBottom, y - logoH);
  } else {
    page.drawText(companyName, {
      x: MARGIN_X,
      y: y - 14,
      size: 16,
      font: fonts.bold,
      color: INK,
    });
    headerBottom = y - 18;
  }

  drawRightText(page, "INVOICE", CONTENT_RIGHT, y - 14, 22, fonts.bold, INK);
  headerBottom = Math.min(headerBottom, y - 22);

  y = headerBottom - mm(4);

  const companyBlockTop = y;
  let leftY = companyBlockTop;
  page.drawText(companyName, {
    x: MARGIN_X,
    y: leftY,
    size: 10,
    font: fonts.bold,
    color: INK,
  });
  leftY -= 12;

  for (const addressLine of company.addressLines) {
    page.drawText(addressLine, {
      x: MARGIN_X,
      y: leftY,
      size: 8.5,
      font: fonts.regular,
      color: MUTED,
    });
    leftY -= 11;
  }

  page.drawText(websiteDisplay, {
    x: MARGIN_X,
    y: leftY,
    size: 8.5,
    font: fonts.regular,
    color: ACCENT,
  });
  leftY -= 11;

  if (company.vatNumber) {
    page.drawText(`VAT No. ${company.vatNumber}`, {
      x: MARGIN_X,
      y: leftY,
      size: 8.5,
      font: fonts.regular,
      color: MUTED,
    });
    leftY -= 11;
  }

  if (company.companyNumber) {
    page.drawText(`Company No. ${company.companyNumber}`, {
      x: MARGIN_X,
      y: leftY,
      size: 8.5,
      font: fonts.regular,
      color: MUTED,
    });
    leftY -= 11;
  }

  let rightY = companyBlockTop;
  const metaLabelWidth = mm(28);
  for (const row of metaRows) {
    drawRightText(
      page,
      row.label,
      CONTENT_RIGHT - metaLabelWidth - mm(2),
      rightY,
      8.5,
      fonts.regular,
      MUTED,
    );
    drawRightText(
      page,
      row.value,
      CONTENT_RIGHT,
      rightY,
      8.5,
      fonts.bold,
      INK,
    );
    rightY -= 12;
  }

  y = Math.min(leftY, rightY) - mm(6);

  page.drawLine({
    start: { x: MARGIN_X, y },
    end: { x: CONTENT_RIGHT, y },
    thickness: 1,
    color: RULE,
  });
  y -= mm(8);

  page.drawText("Bill to / Ship to", {
    x: MARGIN_X,
    y,
    size: 8,
    font: fonts.bold,
    color: MUTED,
  });
  y -= 13;

  for (const [index, line] of shipLines.entries()) {
    page.drawText(line, {
      x: MARGIN_X,
      y,
      size: index === 0 ? 10 : 9,
      font: index === 0 ? fonts.bold : fonts.regular,
      color: INK,
    });
    y -= index === 0 ? 13 : 12;
  }

  y -= mm(4);

  const drawTableHeader = (target: PDFPage, headerY: number) => {
    const bandHeight = mm(8);
    target.drawRectangle({
      x: MARGIN_X,
      y: headerY - mm(2.5),
      width: CONTENT_RIGHT - MARGIN_X,
      height: bandHeight,
      color: BAND,
    });
    const textY = headerY;
    target.drawText("Qty", {
      x: colQty,
      y: textY,
      size: 8,
      font: fonts.bold,
      color: MUTED,
    });
    target.drawText("SKU", {
      x: colSku,
      y: textY,
      size: 8,
      font: fonts.bold,
      color: MUTED,
    });
    target.drawText("Item", {
      x: colItem,
      y: textY,
      size: 8,
      font: fonts.bold,
      color: MUTED,
    });
    drawRightText(
      target,
      "Unit price",
      colUnit + mm(22),
      textY,
      8,
      fonts.bold,
      MUTED,
    );
    drawRightText(target, "Line total", colTotal, textY, 8, fonts.bold, MUTED);
    return headerY - bandHeight - mm(2);
  };

  y = drawTableHeader(page, y);

  const minYForRows = MARGIN_BOTTOM + mm(28);

  for (const row of lineRows) {
    if (y - row.height < minYForRows) {
      page = ensurePage();
      y = PAGE_HEIGHT - MARGIN_TOP;
      page.drawRectangle({
        x: 0,
        y: PAGE_HEIGHT - mm(3.5),
        width: PAGE_WIDTH,
        height: mm(3.5),
        color: ACCENT,
      });
      page.drawText(`Invoice ${invoice.invoiceNumber} (continued)`, {
        x: MARGIN_X,
        y: y - 10,
        size: 10,
        font: fonts.bold,
        color: INK,
      });
      y -= mm(12);
      y = drawTableHeader(page, y);
    }

    const rowTop = y;
    page.drawText(row.qty, {
      x: colQty,
      y: rowTop,
      size: 9,
      font: fonts.regular,
      color: INK,
    });
    page.drawText(row.sku, {
      x: colSku,
      y: rowTop,
      size: 8,
      font: fonts.regular,
      color: INK,
    });
    row.titleLines.forEach((titleLine, index) => {
      page.drawText(titleLine, {
        x: colItem,
        y: rowTop - index * 11,
        size: 9,
        font: fonts.regular,
        color: INK,
      });
    });
    drawRightText(
      page,
      row.unit,
      colUnit + mm(22),
      rowTop,
      9,
      fonts.regular,
      INK,
    );
    drawRightText(page, row.lineTotal, colTotal, rowTop, 9, fonts.regular, INK);

    y -= row.height;
    page.drawLine({
      start: { x: MARGIN_X, y: y + 4 },
      end: { x: CONTENT_RIGHT, y: y + 4 },
      thickness: 0.4,
      color: RULE,
    });
  }

  const totalsBlockHeight = totals.length * 16 + mm(28);
  if (y - totalsBlockHeight < minYForRows) {
    page = ensurePage();
    y = PAGE_HEIGHT - MARGIN_TOP - mm(8);
    page.drawRectangle({
      x: 0,
      y: PAGE_HEIGHT - mm(3.5),
      width: PAGE_WIDTH,
      height: mm(3.5),
      color: ACCENT,
    });
  }

  y -= mm(4);
  page.drawLine({
    start: { x: MARGIN_X, y },
    end: { x: CONTENT_RIGHT, y },
    thickness: 0.75,
    color: RULE,
  });
  y -= mm(8);

  const totalsLeft = CONTENT_RIGHT - mm(70);
  for (const row of totals) {
    const labelFont = row.bold ? fonts.bold : fonts.regular;
    const valueFont = row.bold ? fonts.bold : fonts.regular;
    const size = row.bold ? 11 : 9.5;

    page.drawText(row.label, {
      x: totalsLeft,
      y,
      size,
      font: labelFont,
      color: INK,
    });
    drawRightText(page, row.value, colTotal, y, size, valueFont, INK);
    y -= row.bold ? 18 : 15;
  }

  y -= mm(8);
  const note =
    invoice.footerNote ||
    "Thank you for your order. This invoice is issued for your records.";
  for (const line of wrapText(
    note,
    fonts.regular,
    8,
    CONTENT_RIGHT - MARGIN_X,
  )) {
    if (y < MARGIN_BOTTOM + mm(12)) break;
    page.drawText(line, {
      x: MARGIN_X,
      y,
      size: 8,
      font: fonts.regular,
      color: MUTED,
    });
    y -= 11;
  }

  const pageCount = pages.length;
  pages.forEach((p, index) => {
    drawFooter(p, fonts, company, index + 1, pageCount);
  });

  return doc.save();
}

/**
 * Customer-facing order invoice PDF (no internal costs or profit).
 */
export async function buildOrderInvoicePdf(
  order: StoredOrder,
  company: InvoiceCompanyInfo,
): Promise<Uint8Array> {
  const channel = getSalesChannel(order.tags);
  const metaRows: Array<{ label: string; value: string }> = [
    { label: "Channel", value: channel },
  ];
  if (order.ebayOrderId) {
    metaRows.push({ label: "eBay order", value: order.ebayOrderId });
  }
  if (order.amazonOrderId) {
    metaRows.push({ label: "Amazon order", value: order.amazonOrderId });
  }
  if (order.temuOrderId) {
    metaRows.push({ label: "Temu order", value: order.temuOrderId });
  }

  return buildInvoicePdf(
    {
      invoiceNumber: order.orderNumber,
      invoiceDateIso: order.createdAt,
      currency: order.currency || "GBP",
      billToLines: [
        order.buyerName?.trim() || "Customer",
        ...formatShippingAddressLines(order.shippingAddress),
      ],
      lineItems: order.lineItems.map((item) => ({
        title: item.title,
        quantity: item.quantity,
        unitPrice: item.price,
        sku: resolveLineItemSkuForDisplay(item.sku, item.title, item.temuSku),
      })),
      shipping: order.shippingCharged,
      tax: order.tax,
      metaRows,
      footerNote:
        "Thank you for your order. Payment was taken through the sales channel shown above. This invoice is issued for your records.",
    },
    company,
  );
}
