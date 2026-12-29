import { syncEbayPostageFromApis } from "@/lib/ebay/ebay-postage-enrichment";
import { syncEbayFeesFromFinancesApi } from "@/lib/ebay/sync-fees";
import { getStoredEbayRefreshToken } from "@/lib/ebay/token-store";
import {
  INCORPORATION_START_ISO,
  isShopifyTemuDuplicate,
} from "@/lib/pipeline/hold-rules";
import {
  finishPipelineRun,
  startPipelineRun,
} from "@/lib/pipeline/status-store";
import { runSwitchGatedChannel } from "@/lib/pipeline/switch-gated-run";
import type { ImportDryRunReport, OrderJournalDraft } from "@/lib/quickbooks/import-types";
import { runQuickbooksImport } from "@/lib/quickbooks/import-run";
import {
  dryRunMonthlySubscriptions,
  runMonthlySubscriptions,
} from "@/lib/quickbooks/monthly-subscriptions";
import {
  isAmazonQbPostingEnabled,
  isEbayQbPostingEnabled,
  isMonthlySubscriptionQbPostingEnabled,
  isTemuQbPostingEnabled,
  postingSwitchSnapshot,
} from "@/lib/quickbooks/posting-switches";
import { importMarketplaceOrders } from "@/lib/shopify/import-marketplace-orders";
import { createSupabaseAdmin } from "@/lib/supabase/client";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import { syncTemuOrderAmounts } from "@/lib/temu/sync-order-amounts";
import { syncTemuSettlementFromApi } from "@/lib/temu/sync-settlement-api";
import type { Json } from "@/lib/supabase/database.types";

export type PipelineTrigger = "cron" | "manual" | "script";

export type HeldOrderSummary = {
  channel: string;
  orderNumber: string;
  marketplaceOrderId: string | null;
  reasons: string[];
};

export type AutoPipelineResult = {
  ok: true;
  dryRun: boolean;
  trigger: PipelineTrigger;
  startedAt: string;
  completedAt: string;
  postingSwitches: ReturnType<typeof postingSwitchSnapshot>;
  channelModes: {
    temu: "dry_run" | "post";
    ebay: "dry_run" | "post";
    amazon: "dry_run" | "post";
    monthlySubscriptions: "dry_run" | "post";
  };
  imported: {
    created: number;
    temuCreated: number;
    ebayCreated: number;
    amazonCreated: number;
    skipped: number;
    cancelled: number;
    errors: string[];
  };
  settlement: Awaited<ReturnType<typeof syncTemuSettlementFromApi>>;
  temu: ChannelDryRunSummary;
  ebay: ChannelDryRunSummary;
  amazon: ChannelDryRunSummary;
  subscriptions: Awaited<ReturnType<typeof runMonthlySubscriptions>>;
  skippedDuplicates: HeldOrderSummary[];
  preIncorporation: HeldOrderSummary[];
  quickbooksWrites: number;
};

export type ChannelDryRunSummary = {
  channel: "temu" | "ebay" | "amazon";
  dryRun: boolean;
  postedOrders: number;
  readyOrders: number;
  heldOrders: number;
  alreadyPosted: number;
  wouldPost: Array<{
    orderNumber: string;
    marketplaceOrderId: string;
    entryKind: string;
    docNumber: string;
    grossSale: number;
    vatAmount: number;
    fees: number | null;
    postage: number | null;
    clearingAmount: number | null;
    salesAccount: string;
    feesAccount: string;
    advertisingAccount: string | null;
    postageAccount: string;
    clearingAccount: string;
  }>;
  held: HeldOrderSummary[];
};

function summarizeDraft(order: OrderJournalDraft) {
  return {
    orderNumber: order.orderNumber,
    marketplaceOrderId: order.marketplaceOrderId,
    entryKind: order.entryKind,
    docNumber: order.docNumber,
    grossSale: order.grossSale,
    vatAmount: order.vatAmount,
    fees: order.fees,
    postage: order.postage,
    clearingAmount: order.clearingAmount,
    salesAccount: order.salesAccount,
    feesAccount: order.feesAccount,
    advertisingAccount: order.advertisingAccount,
    postageAccount: order.postageAccount,
    clearingAccount: order.clearingAccount,
  };
}

function summarizeChannel(
  channel: "temu" | "ebay" | "amazon",
  report: ImportDryRunReport,
  dryRun: boolean,
): ChannelDryRunSummary {
  return {
    channel,
    dryRun,
    postedOrders: dryRun ? 0 : report.totals.readyOrders,
    readyOrders: report.totals.readyOrders,
    heldOrders: report.totals.heldOrders,
    alreadyPosted: report.totals.alreadyPosted,
    wouldPost: report.orders.map(summarizeDraft),
    held: report.heldOrders.map((order) => ({
      channel,
      orderNumber: order.orderNumber,
      marketplaceOrderId: order.marketplaceOrderId,
      reasons: order.holdReasons,
    })),
  };
}

async function loadSkippedAndPreIncorporation(): Promise<{
  skippedDuplicates: HeldOrderSummary[];
  preIncorporation: HeldOrderSummary[];
}> {
  const skippedDuplicates: HeldOrderSummary[] = [];
  const preIncorporation: HeldOrderSummary[] = [];
  if (!isSupabaseConfigured()) return { skippedDuplicates, preIncorporation };

  const supabase = createSupabaseAdmin();
  const pageSize = 1000;
  for (let from = 0; from < 20000; from += pageSize) {
    const { data, error } = await supabase
      .from("orders")
      .select("order_number, created_at, temu_order_id, ebay_order_id, amazon_order_id")
      .order("created_at", { ascending: true })
      .range(from, from + pageSize - 1);
    if (error) throw new Error(error.message);
    const rows = data ?? [];
    for (const row of rows) {
      if (
        isShopifyTemuDuplicate({
          orderNumber: row.order_number,
          temuOrderId: row.temu_order_id,
        })
      ) {
        skippedDuplicates.push({
          channel: "temu",
          orderNumber: row.order_number,
          marketplaceOrderId: null,
          reasons: [
            "Shopify duplicate row with no temu_order_id. The Temu original is already posted.",
          ],
        });
      }
      const temuId = row.temu_order_id?.trim();
      if (temuId && row.created_at < INCORPORATION_START_ISO) {
        preIncorporation.push({
          channel: "temu",
          orderNumber: row.order_number,
          marketplaceOrderId: temuId,
          reasons: [
            "Pre-incorporation Temu order before 27 June 2026, including #1603–#1665.",
          ],
        });
      }
    }
    if (rows.length < pageSize) break;
  }
  return { skippedDuplicates, preIncorporation };
}

async function runChannel(
  channel: "temu" | "ebay" | "amazon",
  post: boolean,
): Promise<ImportDryRunReport> {
  return runQuickbooksImport({
    channel,
    limit: 10000,
    dryRun: !post,
    includeUnidentified: false,
    createdFrom: INCORPORATION_START_ISO,
    pipeline: true,
  });
}

export async function runAutoPipeline(options?: {
  trigger?: PipelineTrigger;
  importOrders?: boolean;
  syncSettlement?: boolean;
}): Promise<AutoPipelineResult> {
  const trigger = options?.trigger ?? "manual";
  const startedAt = new Date().toISOString();
  const postingSwitches = postingSwitchSnapshot();
  const anySwitchOn =
    postingSwitches.temu ||
    postingSwitches.ebay ||
    postingSwitches.amazon ||
    postingSwitches.monthlySubscriptions;

  const runId = await startPipelineRun({
    trigger,
    dryRun: !anySwitchOn,
    postingSwitches: postingSwitches as unknown as Json,
  });

  try {
    const imported = options?.importOrders === false
      ? {
          created: 0,
          temuCreated: 0,
          ebayCreated: 0,
          amazonCreated: 0,
          skipped: 0,
          cancelled: 0,
          errors: [] as string[],
        }
      : await importMarketplaceOrders({ days: 7 });

    try {
      await syncTemuOrderAmounts({ onlyMissing: true, limit: 40 });
    } catch (error) {
      imported.errors.push(
        error instanceof Error ? error.message : "Temu amount sync failed.",
      );
    }

    if (await getStoredEbayRefreshToken()) {
      try {
        await syncEbayFeesFromFinancesApi({ days: 30 });
      } catch (error) {
        imported.errors.push(
          error instanceof Error ? error.message : "eBay fee sync failed.",
        );
      }
      try {
        await syncEbayPostageFromApis({
          days: 200,
          maxFulfillmentLookups: 0,
        });
      } catch (error) {
        imported.errors.push(
          error instanceof Error ? error.message : "eBay postage sync failed.",
        );
      }
    }

    const settlement =
      options?.syncSettlement === false
        ? {
            attempted: false,
            csvImported: false,
            fallback: "Settlement API sync skipped.",
            probes: [],
            paymentReport: {
              created: false,
              status: null,
              fileName: null,
              hasFileUrl: false,
              downloadStatus: null,
              downloadBlocked: false,
              error: null,
            },
            notes: [],
          }
        : await syncTemuSettlementFromApi({ days: 6 });

    const temuRun = await runSwitchGatedChannel({
      channel: "temu",
      enabled: isTemuQbPostingEnabled(),
      dryRun: () => runChannel("temu", false),
      post: () => runChannel("temu", true),
    });
    const ebayRun = await runSwitchGatedChannel({
      channel: "ebay",
      enabled: isEbayQbPostingEnabled(),
      dryRun: () => runChannel("ebay", false),
      post: () => runChannel("ebay", true),
    });
    const amazonRun = await runSwitchGatedChannel({
      channel: "amazon",
      enabled: isAmazonQbPostingEnabled(),
      dryRun: () => runChannel("amazon", false),
      post: () => runChannel("amazon", true),
    });
    const subscriptionRun = await runSwitchGatedChannel({
      channel: "subscription",
      enabled: isMonthlySubscriptionQbPostingEnabled(),
      dryRun: async () => {
        const report = await dryRunMonthlySubscriptions();
        return { ...report, dryRun: true, posted: 0 };
      },
      post: () => runMonthlySubscriptions(),
    });
    const extras = await loadSkippedAndPreIncorporation();

    const temu = summarizeChannel("temu", temuRun.result, temuRun.dryRun);
    const ebay = summarizeChannel("ebay", ebayRun.result, ebayRun.dryRun);
    const amazon = summarizeChannel("amazon", amazonRun.result, amazonRun.dryRun);
    const subscriptions = subscriptionRun.result;
    const quickbooksWrites =
      temu.postedOrders + ebay.postedOrders + amazon.postedOrders + subscriptions.posted;
    const dryRun = temu.dryRun && ebay.dryRun && amazon.dryRun && subscriptions.dryRun;

    const result: AutoPipelineResult = {
      ok: true,
      dryRun,
      trigger,
      startedAt,
      completedAt: new Date().toISOString(),
      postingSwitches,
      channelModes: {
        temu: temu.dryRun ? "dry_run" : "post",
        ebay: ebay.dryRun ? "dry_run" : "post",
        amazon: amazon.dryRun ? "dry_run" : "post",
        monthlySubscriptions: subscriptions.dryRun ? "dry_run" : "post",
      },
      imported: {
        created: imported.created,
        temuCreated: imported.temuCreated,
        ebayCreated: imported.ebayCreated,
        amazonCreated: imported.amazonCreated,
        skipped: imported.skipped,
        cancelled: imported.cancelled,
        errors: imported.errors.slice(0, 8),
      },
      settlement,
      temu,
      ebay,
      amazon,
      subscriptions,
      skippedDuplicates: extras.skippedDuplicates,
      preIncorporation: extras.preIncorporation,
      quickbooksWrites,
    };

    await finishPipelineRun(runId, {
      status: "completed",
      imported: result.imported as unknown as Json,
      held: {
        temu: result.temu.held,
        ebay: result.ebay.held,
        amazon: result.amazon.held,
        skippedDuplicates: result.skippedDuplicates,
        preIncorporation: result.preIncorporation,
        subscriptions: result.subscriptions.held,
      } as unknown as Json,
      wouldPost: {
        temu: result.temu.wouldPost,
        ebay: result.ebay.wouldPost,
        amazon: result.amazon.wouldPost,
        subscriptions: result.subscriptions.ready,
        channelModes: result.channelModes,
        quickbooksWrites: result.quickbooksWrites,
      } as unknown as Json,
      settlementApi: result.settlement as unknown as Json,
    });

    console.info(
      dryRun ? "[pipeline] dry run completed" : "[pipeline] switch-gated run completed",
      JSON.stringify({
        trigger,
        dryRun,
        imported: result.imported.created,
        temuReady: result.temu.readyOrders,
        temuHeld: result.temu.heldOrders,
        ebayReady: result.ebay.readyOrders,
        amazonReady: result.amazon.readyOrders,
        subscriptionsReady: result.subscriptions.ready.length,
        postingSwitches,
        channelModes: result.channelModes,
        quickbooksWrites: result.quickbooksWrites,
      }),
    );

    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Pipeline failed.";
    await finishPipelineRun(runId, {
      status: "failed",
      imported: {},
      held: {},
      wouldPost: {},
      settlementApi: {},
      error: message,
    });
    throw error;
  }
}
