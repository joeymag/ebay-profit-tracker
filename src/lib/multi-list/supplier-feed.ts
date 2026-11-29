export type SupplierFeedProduct = {
  id: string;
  barcode: string | null;
  stockCode: string;
  name: string;
  description: string;
  packageContents: string | null;
  heightCm: number | null;
  lengthCm: number | null;
  widthCm: number | null;
  bulletPoints: string[];
  categories: string[];
  imageUrls: string[];
  raw: Record<string, unknown>;
};

type RawProduct = {
  Barcode?: string;
  Stock_Code?: string;
  Product_Name?: string;
  Product_Description?: string;
  Package_Contents?: string;
  Height?: string;
  Length?: string;
  Width?: string;
  Bullet_Points?: string;
  categories?: string;
  Images?: {
    image?: string;
    thumbnail?: string;
    small_image?: string;
  };
};

function decodeHtml(value: string): string {
  return value
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/\/&quot;/gi, '"')
    .replace(/<\/?[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function parseBullets(html: string | undefined): string[] {
  if (!html?.trim()) return [];
  const fromLis = [...html.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/gi)].map((match) =>
    decodeHtml(match[1] ?? ""),
  );
  if (fromLis.length) return fromLis.filter(Boolean).slice(0, 10);
  return decodeHtml(html)
    .split(/[•\n|;]+/)
    .map((part) => part.trim())
    .filter(Boolean)
    .slice(0, 10);
}

function parseNumber(value: string | undefined): number | null {
  if (!value?.trim()) return null;
  const parsed = Number.parseFloat(value.replace(/[^\d.-]/g, ""));
  return Number.isFinite(parsed) ? parsed : null;
}

function collectUrlsFromUnknown(value: unknown, into: string[]) {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (/^https?:\/\//i.test(trimmed)) into.push(trimmed);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectUrlsFromUnknown(item, into);
    return;
  }
  if (value && typeof value === "object") {
    for (const nested of Object.values(value as Record<string, unknown>)) {
      collectUrlsFromUnknown(nested, into);
    }
  }
}

/** Prefer main/base image keys first, then any other http(s) URLs under Images. */
function collectImages(images: RawProduct["Images"] | unknown): string[] {
  const preferred: string[] = [];
  const rest: string[] = [];

  if (images && typeof images === "object" && !Array.isArray(images)) {
    const record = images as Record<string, unknown>;
    for (const key of ["image", "base_image", "main", "thumbnail", "small_image"]) {
      collectUrlsFromUnknown(record[key], preferred);
    }
    for (const [key, value] of Object.entries(record)) {
      if (
        key === "image" ||
        key === "base_image" ||
        key === "main" ||
        key === "thumbnail" ||
        key === "small_image"
      ) {
        continue;
      }
      collectUrlsFromUnknown(value, rest);
    }
  } else {
    collectUrlsFromUnknown(images, rest);
  }

  return [...new Set([...preferred, ...rest])];
}

export function isPlaceholderImageUrl(url: string): boolean {
  return /placeholder/i.test(url);
}

function normalizeProduct(raw: RawProduct): SupplierFeedProduct | null {
  const stockCode = raw.Stock_Code?.trim() || "";
  const name = decodeHtml(raw.Product_Name ?? "");
  if (!stockCode && !name) return null;

  const categories = (raw.categories ?? "")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);

  return {
    id: stockCode || raw.Barcode?.trim() || name,
    barcode: raw.Barcode?.trim() || null,
    stockCode: stockCode || raw.Barcode?.trim() || name,
    name,
    description: decodeHtml(raw.Product_Description ?? ""),
    packageContents: raw.Package_Contents
      ? decodeHtml(raw.Package_Contents)
      : null,
    heightCm: parseNumber(raw.Height),
    lengthCm: parseNumber(raw.Length),
    widthCm: parseNumber(raw.Width),
    bulletPoints: parseBullets(raw.Bullet_Points),
    categories,
    imageUrls: collectImages(raw.Images),
    raw: raw as Record<string, unknown>,
  };
}

/**
 * Parse supplier catalog JSON.
 * Supports Blue Spot shape: `{ products: [{ product: {...} }] }`
 * and a plain array of product objects.
 */
export function parseSupplierFeedJson(raw: unknown): SupplierFeedProduct[] {
  let rows: unknown[] = [];

  if (Array.isArray(raw)) {
    rows = raw;
  } else if (raw && typeof raw === "object") {
    const record = raw as { products?: unknown[]; items?: unknown[] };
    if (Array.isArray(record.products)) rows = record.products;
    else if (Array.isArray(record.items)) rows = record.items;
  }

  const products: SupplierFeedProduct[] = [];
  const seen = new Set<string>();

  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const wrapped = row as { product?: RawProduct };
    const source = wrapped.product ?? (row as RawProduct);
    const product = normalizeProduct(source);
    if (!product || seen.has(product.id)) continue;
    seen.add(product.id);
    products.push(product);
  }

  return products;
}
