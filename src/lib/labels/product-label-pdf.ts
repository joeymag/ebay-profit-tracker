import fs from "fs/promises";
import path from "path";

import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";

/** Same 4" × 6" thermal stock as bag labels (4" wide × 6" tall). */
const PAGE_WIDTH = 4 * 72;
const PAGE_HEIGHT = 6 * 72;
const MARGIN = 22;
const INK = rgb(0, 0, 0);

export type ProductLabelInput = {
  productText: string;
  copies?: number;
};

function wrapText(
  text: string,
  font: PDFFont,
  fontSize: number,
  maxWidth: number,
): string[] {
  const paragraphs = text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter((line, index, arr) => line.length > 0 || (index > 0 && index < arr.length - 1));

  const lines: string[] = [];

  for (const paragraph of paragraphs.length ? paragraphs : [""]) {
    if (!paragraph) {
      lines.push("");
      continue;
    }

    const words = paragraph.split(/\s+/).filter(Boolean);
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
  }

  return lines;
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

function drawCenteredLines(
  page: PDFPage,
  lines: string[],
  font: PDFFont,
  fontSize: number,
  startY: number,
  lineHeight: number,
) {
  let y = startY;
  for (const line of lines) {
    if (line) {
      const width = font.widthOfTextAtSize(line, fontSize);
      page.drawText(line, {
        x: (PAGE_WIDTH - width) / 2,
        y,
        size: fontSize,
        font,
        color: INK,
      });
    }
    y -= lineHeight;
  }
  return y;
}

async function drawBrandHeader(
  page: PDFPage,
  pdf: PDFDocument,
  bold: PDFFont,
): Promise<number> {
  const maxWidth = PAGE_WIDTH - MARGIN * 2;
  const maxLogoHeight = 48;
  let y = PAGE_HEIGHT - MARGIN - 4;

  const logoBytes = await loadLogoBytes();
  if (logoBytes) {
    const image = await pdf.embedPng(logoBytes);
    const scale = Math.min(maxWidth / image.width, maxLogoHeight / image.height);
    const width = image.width * scale;
    const height = image.height * scale;
    page.drawImage(image, {
      x: (PAGE_WIDTH - width) / 2,
      y: y - height,
      width,
      height,
    });
    y -= height + 16;

    const ruleWidth = Math.min(maxWidth * 0.55, width * 0.9);
    page.drawLine({
      start: { x: (PAGE_WIDTH - ruleWidth) / 2, y },
      end: { x: (PAGE_WIDTH + ruleWidth) / 2, y },
      thickness: 0.75,
      color: INK,
    });
    return y - 8;
  }

  const brand = "TS TRADE";
  const brandSize = 22;
  const brandWidth = bold.widthOfTextAtSize(brand, brandSize);
  page.drawText(brand, {
    x: (PAGE_WIDTH - brandWidth) / 2,
    y: y - brandSize,
    size: brandSize,
    font: bold,
    color: INK,
  });
  return y - brandSize - 14;
}

async function drawLabelPage(
  pdf: PDFDocument,
  productText: string,
  fonts: { regular: PDFFont; bold: PDFFont },
) {
  const page = pdf.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
  const brandBottom = await drawBrandHeader(page, pdf, fonts.bold);

  const contentWidth = PAGE_WIDTH - MARGIN * 2;
  const textTop = brandBottom - 28;
  const textBottom = MARGIN + 12;
  const availableHeight = Math.max(48, textTop - textBottom);

  let fontSize = 28;
  let lines = wrapText(productText, fonts.bold, fontSize, contentWidth);

  while (
    fontSize > 12 &&
    (lines.length * (fontSize + 6) - 6 > availableHeight ||
      lines.some(
        (line) =>
          line.length > 0 &&
          fonts.bold.widthOfTextAtSize(line, fontSize) > contentWidth,
      ))
  ) {
    fontSize -= 1;
    lines = wrapText(productText, fonts.bold, fontSize, contentWidth);
  }

  // Cap lines so long paste still fits.
  const lineHeight = fontSize + 6;
  const maxLines = Math.max(1, Math.floor((availableHeight + 6) / lineHeight));
  if (lines.length > maxLines) {
    lines = lines.slice(0, maxLines);
  }

  const blockHeight = lines.length * lineHeight - 6;
  const startY = textTop - (availableHeight - blockHeight) / 2 - fontSize;
  drawCenteredLines(page, lines, fonts.bold, fontSize, startY, lineHeight);
}

export async function buildProductLabelPdf(
  input: ProductLabelInput,
): Promise<Uint8Array> {
  const productText = input.productText.trim();
  if (!productText) {
    throw new Error("Product text is required.");
  }

  const copies = Math.min(50, Math.max(1, Math.round(input.copies ?? 1)));
  const pdf = await PDFDocument.create();
  const fonts = {
    regular: await pdf.embedFont(StandardFonts.Helvetica),
    bold: await pdf.embedFont(StandardFonts.HelveticaBold),
  };

  for (let i = 0; i < copies; i += 1) {
    await drawLabelPage(pdf, productText, fonts);
  }

  return pdf.save();
}
