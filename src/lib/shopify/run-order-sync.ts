import { isOrderCancelled } from "@/lib/orders/order-status";
import { deleteStoredOrder, getStorageBackend, saveOrders } from "@/lib/orders/store";
import { recalculateAllOrderProductCosts } from "@/lib/orders/apply-product-costs";
import { ShopifyApiError } from "@/lib/shopify/client";
import {
  fetchAllShopifyOrders,
  fetchShopifyOrdersUpdatedSince,
  fetchShopifyRefundedOrders,
} from "@/lib/shopify/orders";
import { applyRefundsToStoredOrders } from "@/lib/orders/apply-refunds";
import { enrichOrdersWithEbayPostageAndTracking } from "@/lib/ebay/ebay-postage-enrichment";
import { syncEbayRefundsFromApis } from "@/lib/ebay/sync-refunds";
import { getStoredEbayRefreshToken } from "@/lib/ebay/token-store";
import { enrichOrdersWithLineItemImages } from "@/lib/shopify/line-item-images";
import { enrichOrdersWithPostageAndTracking } from "@/lib/shopify/postage-enrichment";
import { getLastOrderSyncCompletedAt } from "@/lib/shopify/sync-state";
import { syncAmazonTrackingFromDatabase } from "@/lib/amazon/amazon-tracking-enrichment";
import {
  dispatchShopifyFromAmazonPostage,
  dispatchShopifyFromTemuTracking,
} from "@/lib/orders/sync-dispatch";
import {
  enrichOrdersWithTemuTracking,
  syncTemuTrackingFromDatabase,
} from "@/lib/temu/temu-tracking-enrichment";
import { isTemuQbPostingEnabled } from "@/lib/quickbooks/temu-posting-switch";
import { syncTemuOrderAmounts } from "@/lib/temu/sync-order-amounts";
import type { StoredOrder } from "@/lib/orders/types";

export type OrderSyncMode = "quick" | "full";

export type RunOrderSyncOptions = {
  mode?: OrderSyncMode;
  /** Only fetch orders updated since last sync (for scheduled runs). */
  incremental?: boolean;
  /** Skip full DB cost recalc (saveOrders already updates imported rows). */
  skipRecalculateCosts?: boolean;
};

export type RunOrderSyncResult = {
  ok: true;
  mode: OrderSyncMode;
  incremental: boolean;
  imported: number;
  total: number;
  postageLabelsFound: number;
  trackingFound: number;
  syncedAt: string | null;
  storage: string;
  productsImported: number;
  productsTotal: number;
  ordersWithCostsUpdated: number;
  removedCancelled: number;
  updatedSince?: string;
  hint?: string;
};

const DEFAULT_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;
const SYNC_OVERLAP_MS = 10 * 60 * 1000;

/** Keep manual quick sync under Vercel/browser timeouts. */
const QUICK_POSTAGE_RECENT_DAYS = 60;
const QUICK_POSTAGE_MAX_LOOKUPS = 20;
const QUICK_EBAY_FULFILLMENT_LOOKUPS = 15;
const FULL_EBAY_FULFILLMENT_LOOKUPS = 60;
const QUICK_TEMU_TRACKING_LOOKUPS = 40;
const FULL_TEMU_TRACKING_LOOKUPS = 80;

async function applyTemuTrackingEnrichment(
  orders: StoredOrder[],
  options: {
    recentDays?: number;
    maxLookups: number;
  },
): Promise<StoredOrder[]> {
  try {
    const result = await enrichOrdersWithTemuTracking(orders, {
      recentDays: options.recentDays ?? QUICK_POSTAGE_RECENT_DAYS,
      maxLookups: options.maxLookups,
      onlyMissing: true,
    });
    return result.orders;
  } catch (error) {
    console.error("[run-order-sync] Temu tracking enrichment failed:", error);
    return orders;
  }
}

async function applyEbayPostageEnrichment(
  orders: StoredOrder[],
  options: {
    recentDays?: number;
    maxFulfillmentLookups: number;
  },
): Promise<{
  orders: StoredOrder[];
  postageApplied: number;
  trackingApplied: number;
}> {
  try {
    const result = await enrichOrdersWithEbayPostageAndTracking(orders, {
      recentDays: options.recentDays ?? QUICK_POSTAGE_RECENT_DAYS,
      maxFulfillmentLookups: options.maxFulfillmentLookups,
      onlyMissing: true,
    });
    return {
      orders: result.orders,
      postageApplied: result.postageApplied,
      trackingApplied: result.trackingApplied,
    };
  } catch (error) {
    console.error("[run-order-sync] eBay postage enrichment failed:", error);
    return { orders, postageApplied: 0, trackingApplied: 0 };
  }
}

export function resolveIncrementalSince(lastSyncAt: string | null): string {
  if (lastSyncAt) {
    return new Date(new Date(lastSyncAt).getTime() - SYNC_OVERLAP_MS).toISOString();
  }

  return new Date(Date.now() - DEFAULT_LOOKBACK_MS).toISOString();
}

async function enrichOrdersForFullSync(orders: StoredOrder[]): Promise<{
  orders: StoredOrder[];
  withPostage: number;
  withTracking: number;
  labelLookups: number;
}> {
  const ordersWithImages = await enrichOrdersWithLineItemImages(orders, {
    concurrency: 5,
  });

  const shopifyEnriched = await enrichOrdersWithPostageAndTracking(
    ordersWithImages,
    {
      onlyMissingPostage: false,
      concurrency: 8,
    },
  );

  const ebayEnriched = await applyEbayPostageEnrichment(shopifyEnriched.orders, {
    recentDays: 120,
    maxFulfillmentLookups: FULL_EBAY_FULFILLMENT_LOOKUPS,
  });
  const temuEnriched = await applyTemuTrackingEnrichment(ebayEnriched.orders, {
    recentDays: 120,
    maxLookups: FULL_TEMU_TRACKING_LOOKUPS,
  });

  const withPostage = temuEnriched.filter(
    (o) => o.shippingLabelCost != null && o.shippingLabelCost > 0,
  ).length;
  const withTracking = temuEnriched.filter(
    (o) => o.trackingNumbers.length > 0,
  ).length;

  return {
    orders: temuEnriched,
    withPostage,
    withTracking,
    labelLookups: shopifyEnriched.labelLookups,
  };
}

export async function runOrderSync(
  options: RunOrderSyncOptions = {},
): Promise<RunOrderSyncResult> {
  const mode = options.mode ?? "quick";
  const incremental = options.incremental ?? false;

  let updatedSince: string | undefined;
  let orders: StoredOrder[];

  if (incremental) {
    const lastSyncAt = await getLastOrderSyncCompletedAt();
    updatedSince = resolveIncrementalSince(lastSyncAt);
    orders = await fetchShopifyOrdersUpdatedSince(updatedSince);
  } else {
    orders = await fetchAllShopifyOrders();
  }

  let ordersEnriched = orders;
  let withPostage = 0;
  let withTracking = orders.filter((o) => o.trackingNumbers.length > 0).length;
  let labelLookups = 0;

  if (mode === "full") {
    const enriched = await enrichOrdersForFullSync(orders);
    ordersEnriched = enriched.orders;
    withPostage = enriched.withPostage;
    withTracking = enriched.withTracking;
    labelLookups = enriched.labelLookups;
  } else if (incremental) {
    // Auto-sync: small batch — always check for newly bought labels.
    const enriched = await enrichOrdersWithPostageAndTracking(orders, {
      onlyMissingPostage: false,
      concurrency: 8,
    });
    const ebayEnriched = await applyEbayPostageEnrichment(enriched.orders, {
      recentDays: QUICK_POSTAGE_RECENT_DAYS,
      maxFulfillmentLookups: QUICK_EBAY_FULFILLMENT_LOOKUPS,
    });
    ordersEnriched = await applyTemuTrackingEnrichment(ebayEnriched.orders, {
      recentDays: QUICK_POSTAGE_RECENT_DAYS,
      maxLookups: QUICK_TEMU_TRACKING_LOOKUPS,
    });
    withPostage = ordersEnriched.filter(
      (o) => o.shippingLabelCost != null && o.shippingLabelCost > 0,
    ).length;
    withTracking = ordersEnriched.filter(
      (o) => o.trackingNumbers.length > 0,
    ).length;
    labelLookups = enriched.labelLookups;
  } else {
    // Manual quick sync: light postage backfill only (avoids timeouts).
    const enriched = await enrichOrdersWithPostageAndTracking(orders, {
      onlyMissingPostage: true,
      recentDays: QUICK_POSTAGE_RECENT_DAYS,
      maxLabelLookups: QUICK_POSTAGE_MAX_LOOKUPS,
      concurrency: 6,
    });
    const ebayEnriched = await applyEbayPostageEnrichment(enriched.orders, {
      recentDays: QUICK_POSTAGE_RECENT_DAYS,
      maxFulfillmentLookups: QUICK_EBAY_FULFILLMENT_LOOKUPS,
    });
    ordersEnriched = await applyTemuTrackingEnrichment(ebayEnriched.orders, {
      recentDays: QUICK_POSTAGE_RECENT_DAYS,
      maxLookups: QUICK_TEMU_TRACKING_LOOKUPS,
    });
    withPostage = ordersEnriched.filter(
      (o) => o.shippingLabelCost != null && o.shippingLabelCost > 0,
    ).length;
    withTracking = ordersEnriched.filter(
      (o) => o.trackingNumbers.length > 0,
    ).length;
    labelLookups = enriched.labelLookups;
  }

  let removedCancelled = 0;
  for (const order of ordersEnriched) {
    if (isOrderCancelled(order)) {
      const removed = await deleteStoredOrder(order.shopifyId);
      if (removed) {
        removedCancelled += 1;
      }
    }
  }

  const activeOrders = ordersEnriched.filter((order) => !isOrderCancelled(order));

  const syncedAt = new Date().toISOString();
  const database = await saveOrders(activeOrders, syncedAt, {
    postageLabelsFound: withPostage,
    trackingFound: withTracking,
  });

  // Backfill Temu tracking from Supabase rows (covers past orders outside this Shopify batch).
  let temuTrackingUpdated = 0;
  let temuShopifyDispatched = 0;
  try {
    const temuSync = await syncTemuTrackingFromDatabase({
      days: mode === "full" ? 120 : QUICK_POSTAGE_RECENT_DAYS,
      maxLookups: mode === "full" ? FULL_TEMU_TRACKING_LOOKUPS : QUICK_TEMU_TRACKING_LOOKUPS,
    });
    temuTrackingUpdated = temuSync.trackingUpdated;
    if (temuTrackingUpdated > 0) {
      withTracking += temuTrackingUpdated;
    }
    if (temuSync.labelCostUpdated > 0) {
      console.info(
        "[run-order-sync] Temu label costs filled:",
        temuSync.labelCostUpdated,
      );
    }
  } catch (error) {
    console.error("[run-order-sync] Temu tracking database sync failed:", error);
  }

  try {
    const temuAmounts = await syncTemuOrderAmounts({
      onlyMissing: mode !== "full",
      limit: mode === "full" ? 80 : 25,
    });
    if (temuAmounts.updated > 0 || temuAmounts.calculating > 0) {
      console.info(
        "[run-order-sync] Temu amount sync",
        JSON.stringify({
          updated: temuAmounts.updated,
          calculating: temuAmounts.calculating,
          failed: temuAmounts.failed,
        }),
      );
    }
  } catch (error) {
    console.error("[run-order-sync] Temu amount sync failed:", error);
  }

  if (!isTemuQbPostingEnabled()) {
    console.info(
      "[run-order-sync] Temu QuickBooks posting skipped; TEMU_QB_POSTING_ENABLED is off",
    );
  }

  try {
    const amazonSync = await syncAmazonTrackingFromDatabase({
      days: mode === "full" ? 45 : QUICK_POSTAGE_RECENT_DAYS,
      maxLookups: mode === "full" ? 40 : 15,
    });
    if (amazonSync.trackingUpdated > 0) {
      withTracking += amazonSync.trackingUpdated;
    }
    const amazonDispatch = await dispatchShopifyFromAmazonPostage();
    if (amazonDispatch.errors.length > 0) {
      console.error(
        "[run-order-sync] Amazon Shopify dispatch errors:",
        amazonDispatch.errors,
      );
    }
  } catch (error) {
    console.error("[run-order-sync] Amazon tracking sync failed:", error);
  }

  try {
    const temuDispatch = await dispatchShopifyFromTemuTracking();
    temuShopifyDispatched = temuDispatch.fulfilled;
    if (temuDispatch.errors.length > 0) {
      console.error(
        "[run-order-sync] Temu Shopify dispatch errors:",
        temuDispatch.errors,
      );
    }
  } catch (error) {
    console.error("[run-order-sync] Temu Shopify dispatch failed:", error);
  }

  try {
    const shopifyRefunds = await fetchShopifyRefundedOrders();
    const shopifyRefundsUpdated =
      await applyRefundsToStoredOrders(shopifyRefunds);
    if (shopifyRefundsUpdated > 0) {
      console.info(
        "[run-order-sync] Shopify refunds applied:",
        shopifyRefundsUpdated,
      );
    }
  } catch (error) {
    console.error("[run-order-sync] Shopify refund sync failed:", error);
  }

  try {
    if (await getStoredEbayRefreshToken()) {
      const refunds = await syncEbayRefundsFromApis({
        days: mode === "full" ? 365 : 90,
      });
      if (refunds.updated > 0) {
        console.info(
          "[run-order-sync] eBay refunds applied:",
          JSON.stringify({
            updated: refunds.updated,
            refundedOrders: refunds.refundedOrders,
            refundTransactions: refunds.refundTransactions,
          }),
        );
      }
    }
  } catch (error) {
    console.error("[run-order-sync] eBay refund sync failed:", error);
  }

  const shouldRecalculate =
    !options.skipRecalculateCosts && !incremental && mode === "full";
  const ordersRecalculated = shouldRecalculate
    ? await recalculateAllOrderProductCosts()
    : 0;

  return {
    ok: true,
    mode,
    incremental,
    imported: orders.length,
    total: database.orders.length,
    postageLabelsFound: withPostage,
    trackingFound: withTracking,
    syncedAt: database.syncedAt,
    storage: getStorageBackend(),
    productsImported: 0,
    productsTotal: 0,
    ordersWithCostsUpdated: ordersRecalculated,
    removedCancelled,
    updatedSince,
    hint:
      temuShopifyDispatched > 0
        ? `Marked ${temuShopifyDispatched} Temu order(s) dispatched in Shopify with tracking.`
        : temuTrackingUpdated > 0
          ? `Filled Temu tracking/label cost on ${temuTrackingUpdated} past order(s).`
          : mode === "quick" && !incremental
            ? labelLookups > 0
              ? `Checked ${labelLookups} recent order(s) for Shopify postage labels.`
              : "Quick sync finished. Auto-sync applies postage when new labels are bought."
            : incremental
              ? "Auto-sync imports changed Shopify orders and applies postage when a shipping label was purchased."
              : undefined,
  };
}

export function isShopifyApiSyncError(
  error: unknown,
): error is ShopifyApiError {
  return error instanceof ShopifyApiError;
}
