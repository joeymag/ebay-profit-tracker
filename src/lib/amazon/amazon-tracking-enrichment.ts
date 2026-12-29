import {
  fetchAmazonOrderTracking,
  isAmazonTrackingUnavailable,
} from "@/lib/amazon/order-tracking";
import { getStoredAmazonRefreshToken } from "@/lib/amazon/token-store";
import { createSupabaseAdmin } from "@/lib/supabase/client";
import { isSupabaseConfigured } from "@/lib/supabase/config";

const LOOKUP_DELAY_MS = 250;

export type SyncAmazonTrackingResult = {
  ok: true;
  days: number;
  candidates: number;
  trackingUpdated: number;
  lookups: number;
  skipped: boolean;
  skipReason?: string;
  syncedAt: string;
};

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function mergeTracking(existing: string[], incoming: string[]): string[] {
  return [
    ...new Set(
      [...existing, ...incoming].map((number) => number.trim()).filter(Boolean),
    ),
  ];
}

/**
 * Copy Amazon Buy Shipping tracking onto stored Amazon orders that do not
 * have a tracking number yet.
 */
export async function syncAmazonTrackingFromDatabase(options?: {
  days?: number;
  maxLookups?: number;
}): Promise<SyncAmazonTrackingResult> {
  const syncedAt = new Date().toISOString();
  const days = Math.min(Math.max(options?.days ?? 21, 1), 60);
  const maxLookups = options?.maxLookups ?? 25;

  if (!isSupabaseConfigured()) {
    return {
      ok: true,
      days,
      candidates: 0,
      trackingUpdated: 0,
      lookups: 0,
      skipped: true,
      skipReason: "Supabase is not configured.",
      syncedAt,
    };
  }

  if (!(await getStoredAmazonRefreshToken())) {
    return {
      ok: true,
      days,
      candidates: 0,
      trackingUpdated: 0,
      lookups: 0,
      skipped: true,
      skipReason: "Amazon is not connected.",
      syncedAt,
    };
  }

  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
  const supabase = createSupabaseAdmin();
  const { data, error } = await supabase
    .from("orders")
    .select("shopify_id, amazon_order_id, tracking_numbers, shipping_carrier")
    .gte("created_at", since)
    .not("amazon_order_id", "is", null)
    .order("created_at", { ascending: false })
    .limit(200);

  if (error || !data) {
    return {
      ok: true,
      days,
      candidates: 0,
      trackingUpdated: 0,
      lookups: 0,
      skipped: true,
      skipReason: error?.message || "Could not load Amazon orders.",
      syncedAt,
    };
  }

  const candidates = data.filter(
    (row) =>
      Boolean(row.amazon_order_id?.trim()) &&
      !(row.tracking_numbers ?? []).some((number) => number.trim()),
  );

  let trackingUpdated = 0;
  let lookups = 0;

  for (const row of candidates) {
    if (lookups >= maxLookups) break;
    const amazonOrderId = row.amazon_order_id?.trim();
    if (!amazonOrderId) continue;

    lookups += 1;
    try {
      const tracking = await fetchAmazonOrderTracking(amazonOrderId);
      if (tracking.trackingNumbers.length === 0) {
        if (lookups < maxLookups) await sleep(LOOKUP_DELAY_MS);
        continue;
      }

      const nextNumbers = mergeTracking(
        row.tracking_numbers ?? [],
        tracking.trackingNumbers,
      );
      await supabase
        .from("orders")
        .update({
          tracking_numbers: nextNumbers,
          shipping_carrier: tracking.carrier || row.shipping_carrier,
        })
        .eq("shopify_id", row.shopify_id);
      trackingUpdated += 1;
    } catch (err) {
      if (!isAmazonTrackingUnavailable(err)) {
        console.error(
          "[amazon-tracking] lookup failed:",
          amazonOrderId,
          err instanceof Error ? err.message : err,
        );
      }
    }
    if (lookups < maxLookups) await sleep(LOOKUP_DELAY_MS);
  }

  return {
    ok: true,
    days,
    candidates: candidates.length,
    trackingUpdated,
    lookups,
    skipped: false,
    syncedAt,
  };
}
