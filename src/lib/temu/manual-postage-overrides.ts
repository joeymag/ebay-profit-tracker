export type TemuPostageSource =
  | "temu_label"
  | "third_party_flat"
  | "temu_label_off_balance";

export type TemuManualPostageOverride = {
  temuOrderId: string;
  orderNumber: string;
  postageGross: number;
  source: "temu_label_off_balance";
  reason: string;
  decidedAt: string;
};

/**
 * Manual postage overrides for Temu orders whose label is not in the Finance
 * report balance. These take precedence over the third-party flat label.
 * A CSV-linked Temu label still wins if one is later linked.
 */
export const TEMU_MANUAL_POSTAGE_OVERRIDES: Record<
  string,
  TemuManualPostageOverride
> = {
  "PO-210-21747296922230457": {
    temuOrderId: "PO-210-21747296922230457",
    orderNumber: "#2127",
    postageGross: 2.58,
    source: "temu_label_off_balance",
    reason:
      "Label bought on Temu outside the balance. Treat £2.58 as a VAT-inclusive Temu label: net £2.15, VAT £0.43.",
    decidedAt: "2026-12-29",
  },
};

export function temuManualPostageOverride(
  temuOrderId: string | null | undefined,
): TemuManualPostageOverride | null {
  const id = temuOrderId?.trim();
  if (!id) return null;
  return TEMU_MANUAL_POSTAGE_OVERRIDES[id] ?? null;
}
