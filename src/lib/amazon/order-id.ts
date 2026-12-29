const AMAZON_ORDER_ID_PATTERN = /\b(\d{3}-\d{7}-\d{7})\b/;

export function normalizeAmazonOrderId(
  value: string | null | undefined,
): string | null {
  const trimmed = value?.trim() ?? "";
  if (!trimmed) return null;
  const match = trimmed.match(AMAZON_ORDER_ID_PATTERN);
  return match?.[1] ?? trimmed;
}

export function parseAmazonOrderIdFromTags(
  tags: string | null | undefined,
): string | null {
  const match = tags?.match(/amazon-order-(\d{3}-\d{7}-\d{7})/i);
  return match?.[1] ?? null;
}

export function amazonOrderIdsMatch(
  left: string | null | undefined,
  right: string | null | undefined,
): boolean {
  const a = normalizeAmazonOrderId(left);
  const b = normalizeAmazonOrderId(right);
  return Boolean(a && b && a === b);
}
