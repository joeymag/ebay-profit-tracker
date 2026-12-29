export const INCORPORATION_START_ISO = "2026-06-27T00:00:00.000Z";
export const PRE_INCORPORATION_ORDER_NUMBERS = new Set(
  Array.from({ length: 1665 - 1603 + 1 }, (_, index) => `#${1603 + index}`),
);
export const SHOPIFY_TEMU_DUPLICATE_ORDER_NUMBERS = new Set([
  "#2747",
  "#2759",
  "#2765",
  "#2786",
  "#2794",
  "#2799",
]);

export function isPreIncorporationOrder(input: {
  orderNumber?: string | null;
  createdAt?: string | null;
}): boolean {
  const orderNumber = input.orderNumber?.trim() ?? "";
  if (PRE_INCORPORATION_ORDER_NUMBERS.has(orderNumber)) return true;
  const createdAt = input.createdAt?.trim() ?? "";
  return Boolean(createdAt) && createdAt < INCORPORATION_START_ISO;
}

export function isShopifyTemuDuplicate(input: {
  orderNumber?: string | null;
  temuOrderId?: string | null;
}): boolean {
  const orderNumber = input.orderNumber?.trim() ?? "";
  if (!SHOPIFY_TEMU_DUPLICATE_ORDER_NUMBERS.has(orderNumber)) return false;
  return !input.temuOrderId?.trim();
}
