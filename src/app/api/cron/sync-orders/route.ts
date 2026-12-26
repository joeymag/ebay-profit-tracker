import { after, NextResponse } from "next/server";

import { syncEbayPostageFromApis } from "@/lib/ebay/ebay-postage-enrichment";
import { syncTemuTrackingFromDatabase } from "@/lib/temu/temu-tracking-enrichment";
import { saveEbayTrafficHistory } from "@/lib/ebay/save-traffic";
import {
  ebayLiveListingsNeedRefresh,
  syncEbayLiveListings,
} from "@/lib/ebay/save-live-listings";
import { geocodePendingOrders } from "@/lib/geocoding/geocode";
import {
  dispatchShopifyFromEbayPostage,
  dispatchShopifyFromTemuTracking,
  pushShopifyTrackingToMarketplaces,
} from "@/lib/orders/sync-dispatch";
import { syncEbayFeesFromFinancesApi } from "@/lib/ebay/sync-fees";
import { syncEbayRefundsFromApis } from "@/lib/ebay/sync-refunds";
import { getStoredEbayRefreshToken } from "@/lib/ebay/token-store";
import { importMarketplaceOrders } from "@/lib/shopify/import-marketplace-orders";
import {
  isShopifyApiSyncError,
  runOrderSync,
} from "@/lib/shopify/run-order-sync";
import { getShopifyConfig } from "@/lib/shopify/config";

export const maxDuration = 300;

function isAuthorizedCron(request: Request): boolean {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) {
    return false;
  }

  const auth = request.headers.get("authorization");
  return auth === `Bearer ${secret}`;
}

async function runAutoSync(): Promise<void> {
  try {
    const imported = await importMarketplaceOrders({ days: 3 });
    console.info(
      "[cron/sync-orders] marketplace import",
      JSON.stringify({
        created: imported.created,
        temuCreated: imported.temuCreated,
        temuDispatched: imported.temuDispatched,
        skipped: imported.skipped,
        addressesUpdated: imported.addressesUpdated,
        cancelled: imported.cancelled,
        errors: imported.errors.slice(0, 3),
      }),
    );
  } catch (error) {
    console.error("[cron/sync-orders] marketplace import failed:", error);
  }

  const orderResult = await runOrderSync({
    mode: "quick",
    incremental: true,
    skipRecalculateCosts: true,
  });

  try {
    const temuTracking = await syncTemuTrackingFromDatabase({
      days: 60,
      maxLookups: 40,
    });
    console.info(
      "[cron/sync-orders] Temu tracking sync",
      JSON.stringify({
        trackingUpdated: temuTracking.trackingUpdated,
        labelCostUpdated: temuTracking.labelCostUpdated,
        lookups: temuTracking.lookups,
        candidates: temuTracking.candidates,
        skipped: temuTracking.skipped,
      }),
    );
  } catch (error) {
    console.error("[cron/sync-orders] Temu tracking sync failed:", error);
  }

  try {
    const temuDispatched = await dispatchShopifyFromTemuTracking();
    console.info(
      "[cron/sync-orders] Temu Shopify dispatch",
      JSON.stringify(temuDispatched),
    );
  } catch (error) {
    console.error("[cron/sync-orders] Temu Shopify dispatch failed:", error);
  }

  const refreshToken = await getStoredEbayRefreshToken();
  if (refreshToken) {
    try {
      await syncEbayFeesFromFinancesApi({ days: 30 });
    } catch (error) {
      console.error("[cron/sync-orders] eBay fee sync failed:", error);
    }

    try {
      const refunds = await syncEbayRefundsFromApis({ days: 90 });
      console.info(
        "[cron/sync-orders] eBay refund sync",
        JSON.stringify({
          updated: refunds.updated,
          refundedOrders: refunds.refundedOrders,
          refundTransactions: refunds.refundTransactions,
        }),
      );
    } catch (error) {
      console.error("[cron/sync-orders] eBay refund sync failed:", error);
    }

    try {
      const postageResult = await syncEbayPostageFromApis({
        days: 30,
        maxFulfillmentLookups: 25,
      });
      console.info(
        "[cron/sync-orders] eBay postage sync",
        JSON.stringify({
          postageUpdated: postageResult.postageUpdated,
          trackingUpdated: postageResult.trackingUpdated,
          skipped: postageResult.skipped,
        }),
      );
    } catch (error) {
      console.error("[cron/sync-orders] eBay postage sync failed:", error);
    }

    try {
      const dispatched = await dispatchShopifyFromEbayPostage();
      console.info(
        "[cron/sync-orders] eBay postage dispatch",
        JSON.stringify(dispatched),
      );
    } catch (error) {
      console.error("[cron/sync-orders] eBay postage dispatch failed:", error);
    }
  }

  try {
    const pushed = await pushShopifyTrackingToMarketplaces();
    console.info(
      "[cron/sync-orders] marketplace dispatch",
      JSON.stringify(pushed),
    );
  } catch (error) {
    console.error("[cron/sync-orders] marketplace dispatch failed:", error);
  }

  try {
    const traffic = await saveEbayTrafficHistory();
    console.info("[cron/sync-orders] eBay analytics", JSON.stringify(traffic));
  } catch (error) {
    console.error("[cron/sync-orders] eBay analytics failed:", error);
  }

  try {
    if (await ebayLiveListingsNeedRefresh()) {
      const listings = await syncEbayLiveListings();
      console.info("[cron/sync-orders] eBay listings", JSON.stringify(listings));
    }
  } catch (error) {
    console.error("[cron/sync-orders] eBay listings failed:", error);
  }

  try {
    const geocode = await geocodePendingOrders({ limit: 200 });
    console.info("[cron/sync-orders] geocode", JSON.stringify(geocode));
  } catch (error) {
    console.error("[cron/sync-orders] geocode failed:", error);
  }

  console.info(
    "[cron/sync-orders] completed",
    JSON.stringify({
      imported: orderResult.imported,
      updatedSince: orderResult.updatedSince,
    }),
  );
}

export async function GET(request: Request) {
  if (!isAuthorizedCron(request)) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }

  const config = getShopifyConfig();
  if (!config.isConfigured) {
    return NextResponse.json(
      { ok: false, error: "Shopify is not configured." },
      { status: 400 },
    );
  }

  after(async () => {
    try {
      await runAutoSync();
    } catch (error) {
      if (isShopifyApiSyncError(error)) {
        console.error("[cron/sync-orders] Shopify error:", error.message);
        return;
      }

      console.error(
        "[cron/sync-orders] failed:",
        error instanceof Error ? error.message : error,
      );
    }
  });

  return NextResponse.json({
    ok: true,
    status: "started",
    message:
      "Auto-sync started. cron-job.org only needs this quick response; sync continues on the server.",
  });
}
