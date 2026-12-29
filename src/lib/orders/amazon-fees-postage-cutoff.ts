/**
 * Amazon fees and postage rules apply only to orders created on or after
 * 27 June 2026 00:00 Europe/London. Lift later by moving this earlier or
 * removing the cutoff check.
 */
export const AMAZON_FEES_POSTAGE_CUTOFF = "2026-06-26T23:00:00.000Z";

export function isAmazonFeesPostageInScope(
  createdAt: string | null | undefined,
  ignoreCutoff = false,
): boolean {
  if (ignoreCutoff) return true;
  if (!createdAt) return false;
  const created = Date.parse(createdAt);
  const cutoff = Date.parse(AMAZON_FEES_POSTAGE_CUTOFF);
  return Number.isFinite(created) && created >= cutoff;
}
