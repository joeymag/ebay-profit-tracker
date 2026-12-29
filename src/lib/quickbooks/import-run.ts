import {
  QUICKBOOKS_COMPANY_NAME,
  type ImportChannel,
} from "@/lib/quickbooks/accounts";
import { isAmazonFeesPostageInScope } from "@/lib/orders/amazon-fees-postage-cutoff";
import { fetchAmazonOrderFees } from "@/lib/quickbooks/channel-fees";
import {
  createJournalEntry,
  fetchQuickbooksAccounts,
  fetchQuickbooksCompanyName,
  fetchQuickbooksTaxCodes,
  findJournalEntryByDocNumber,
} from "@/lib/quickbooks/client";
import type {
  ImportDryRunReport,
  OrderJournalDraft,
} from "@/lib/quickbooks/import-types";
import {
  buildOrderJournalPayload,
  buildPayoutJournalPayload,
  payoutDocNumber,
} from "@/lib/quickbooks/journal";
import { roundMoney } from "@/lib/quickbooks/money";
import {
  loadChannelOrders,
  loadUnidentifiedOrders,
} from "@/lib/quickbooks/order-reader";
import {
  mapOrderToJournal,
  type SourceOrder,
} from "@/lib/quickbooks/order-mapper";
import { buildPayoutDrafts } from "@/lib/quickbooks/payouts";
import {
  isPostedOrder,
  isPostedPayout,
  loadPostedOrderKeys,
  loadPostedPayoutKeys,
  postedOrderKey,
  recordPostedOrder,
  recordPostedPayout,
} from "@/lib/quickbooks/posted-store";
import { notifyPipelineFailure } from "@/lib/pipeline/failure-alerts";
import { postJournalWithRetry } from "@/lib/pipeline/post-retry";
import {
  assertAmazonQbPostingAllowed,
  assertEbayQbPostingAllowed,
  assertTemuQbPostingAllowed,
  isAmazonQbPostingEnabled,
  isChannelQbPostingEnabled,
  isEbayQbPostingEnabled,
  isTemuQbPostingEnabled,
} from "@/lib/quickbooks/posting-switches";
import {
  getStoredQuickbooksConnection,
  updateQuickbooksCompanyName,
} from "@/lib/quickbooks/token-store";

/** Posting stays locked except for the approved 10-order Amazon check batch. */
export const QUICKBOOKS_IMPORT_POSTING_ALLOWED = false;
export const APPROVED_EBAY_POST_LIMIT = 0;
export const APPROVED_AMAZON_POST_LIMIT = 10;

export const DEFAULT_EBAY_BATCH_SIZE = 5;

async function enrichChannelFees(
  channel: ImportChannel,
  orders: SourceOrder[],
): Promise<SourceOrder[]> {
  if (channel === "ebay") return orders;

  const enriched: SourceOrder[] = [];
  for (const order of orders) {
    if (channel === "amazon" && order.amazonOrderId) {
      if (!isAmazonFeesPostageInScope(order.createdAt)) {
        if (order.amazonFeesActual != null) {
          enriched.push(order);
          continue;
        }
        try {
          const fees = await fetchAmazonOrderFees(order.amazonOrderId);
          enriched.push({
            ...order,
            amazonFeesActual: fees?.fees ?? null,
            amazonAdsFeeActual: fees?.adsFee ?? null,
          });
        } catch {
          enriched.push({
            ...order,
            amazonFeesActual: null,
            amazonAdsFeeActual: null,
          });
        }
        continue;
      }
      // QuickBooks uses released fees only. Deferred amounts stay off the journal.
      enriched.push({
        ...order,
        amazonFeesActual: order.amazonFeesActual ?? null,
        amazonAdsFeeActual: order.amazonAdsFeeActual ?? null,
      });
      continue;
    }

    if (channel === "temu" && order.temuOrderId) {
      // Use stored Temu settlement fees. Never invent a fee from eBay or Amazon rates.
      enriched.push(order);
      continue;
    }

    enriched.push(order);
  }
  return enriched;
}

export function holdDuplicateAmazonOrderJournals(
  drafts: OrderJournalDraft[],
): OrderJournalDraft[] {
  const groups = new Map<string, OrderJournalDraft[]>();
  for (const draft of drafts) {
    if (draft.channel !== "amazon") continue;
    if (!isAmazonFeesPostageInScope(draft.createdAt)) continue;
    const key = draft.marketplaceOrderId.trim();
    if (!key) continue;
    const list = groups.get(key) ?? [];
    list.push(draft);
    groups.set(key, list);
  }

  const holdShopifyIds = new Set<number>();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const posted = group.filter((draft) => draft.status === "already_posted");
    const unposted = group
      .filter((draft) => draft.status !== "already_posted")
      .sort((a, b) => a.shopifyId - b.shopifyId);
    if (posted.length > 0) {
      for (const draft of unposted) holdShopifyIds.add(draft.shopifyId);
      continue;
    }
    for (const draft of unposted.slice(1)) {
      holdShopifyIds.add(draft.shopifyId);
    }
  }

  return drafts.map((draft) => {
    if (!holdShopifyIds.has(draft.shopifyId)) return draft;
    const reason = `Amazon order ${draft.marketplaceOrderId} has more than one tracker copy, so this extra copy was held and not posted twice.`;
    return {
      ...draft,
      status: "held",
      holdReasons: [...draft.holdReasons, reason],
      lines: [],
    };
  });
}

function mapOrders(
  orders: SourceOrder[],
  postedKeys: Set<string>,
): OrderJournalDraft[] {
  return holdDuplicateAmazonOrderJournals(
    orders
    .map((order) => {
      const channel = order.ebayOrderId?.trim()
        ? "ebay"
        : order.amazonOrderId?.trim()
          ? "amazon"
          : order.temuOrderId?.trim()
            ? "temu"
            : null;
      const marketplaceOrderId =
        order.ebayOrderId?.trim() ||
        order.amazonOrderId?.trim() ||
        order.temuOrderId?.trim() ||
        "";
      return mapOrderToJournal(order, {
        alreadyPostedSale: channel
          ? postedKeys.has(postedOrderKey(channel, marketplaceOrderId, "sale"))
          : false,
        alreadyPostedReversal: channel
          ? postedKeys.has(
              postedOrderKey(channel, marketplaceOrderId, "reversal"),
            )
          : false,
      });
    })
    .filter((draft): draft is OrderJournalDraft => draft != null),
  );
}

export async function runQuickbooksImport(options?: {
  channel?: ImportChannel;
  limit?: number;
  dryRun?: boolean;
  includeUnidentified?: boolean;
  createdFrom?: string;
  pipeline?: boolean;
}): Promise<ImportDryRunReport> {
  const dryRun = options?.dryRun !== false;
  const channel = options?.channel ?? "ebay";
  const pipeline = options?.pipeline === true;
  if (channel === "temu" && !dryRun) {
    assertTemuQbPostingAllowed("runQuickbooksImport");
  }
  if (channel === "ebay" && !dryRun) {
    assertEbayQbPostingAllowed("runQuickbooksImport");
  }
  if (channel === "amazon" && !dryRun) {
    assertAmazonQbPostingAllowed("runQuickbooksImport");
  }
  const requestedLimit = options?.limit ?? DEFAULT_EBAY_BATCH_SIZE;
  const limit =
    dryRun || pipeline
      ? Math.min(Math.max(requestedLimit, 1), 10000)
      : Math.min(Math.max(requestedLimit, 1), 25);
  const postingThisApprovedEbayBatch =
    !dryRun &&
    channel === "ebay" &&
    limit <= APPROVED_EBAY_POST_LIMIT;
  const postingThisApprovedAmazonBatch =
    !dryRun &&
    channel === "amazon" &&
    limit > 0 &&
    limit <= APPROVED_AMAZON_POST_LIMIT;
  const postingThisPipelineChannel =
    pipeline && !dryRun && isChannelQbPostingEnabled(channel);
  if (
    !dryRun &&
    !QUICKBOOKS_IMPORT_POSTING_ALLOWED &&
    !postingThisApprovedEbayBatch &&
    !postingThisApprovedAmazonBatch &&
    !postingThisPipelineChannel
  ) {
    throw new Error(
      "QuickBooks posting is locked except for the approved 10-order Amazon check batch.",
    );
  }
  const connection = await getStoredQuickbooksConnection();
  const postedKeys = await loadPostedOrderKeys();
  const postedPayoutKeys = await loadPostedPayoutKeys();

  const allChannelOrders = await enrichChannelFees(
    channel,
    await loadChannelOrders({
      channel,
      createdFrom: options?.createdFrom,
    }),
  );
  if (allChannelOrders.length === 0) {
    throw new Error(
      `No ${channel} orders were loaded. The import needs server database access to read public.orders.`,
    );
  }
  const mappedAll = mapOrders(allChannelOrders, postedKeys);
  const alreadyPostedAll = mappedAll.filter(
    (order) => order.status === "already_posted",
  );
  const unposted = mappedAll.filter((order) => order.status !== "already_posted");
  const mapped = (
    channel === "amazon"
      ? unposted.filter(
          (order) => order.status === "ready" || order.status === "reversal",
        )
      : unposted
  ).slice(0, limit);
  const batchIds = new Set(mapped.map((order) => order.marketplaceOrderId));
  const extraHeld = mappedAll.filter(
    (order) => order.status === "held" && !batchIds.has(order.marketplaceOrderId),
  );

  const unidentifiedOrders =
    options?.includeUnidentified === false ? [] : await loadUnidentifiedOrders();

  const payouts = await buildPayoutDrafts({
    channel,
    orderIds: mapped.map((order) => order.marketplaceOrderId),
    postedPayoutKeys,
  });

  const ready = mapped.filter(
    (order) => order.status === "ready" || order.status === "reversal",
  );
  const heldOrders = [
    ...mapped.filter((order) => order.status === "held"),
    ...extraHeld,
  ];
  const alreadyPosted = alreadyPostedAll;

  if (!dryRun) {
    if (!pipeline && ready.length !== mapped.length) {
      throw new Error(
        "The approved QuickBooks batch includes a held or already posted order, so nothing was written.",
      );
    }
    await postReadyOrders(ready);
  }

  return {
    ok: true,
    dryRun,
    postingLocked:
      dryRun ||
      !QUICKBOOKS_IMPORT_POSTING_ALLOWED ||
      (channel === "temu" && !isTemuQbPostingEnabled()) ||
      (channel === "ebay" && !isEbayQbPostingEnabled()) ||
      (channel === "amazon" && !isAmazonQbPostingEnabled()),
    companyName: connection?.companyName ?? null,
    quickbooksConnected: Boolean(connection),
    channel,
    batchSize: limit,
    generatedAt: new Date().toISOString(),
    vatNote:
      channel === "amazon"
        ? "Each Amazon order price and seller fee are treated as VAT-inclusive. VAT is one sixth of the price and one sixth of the fee. The net sale is posted to Amazon sales, the net fee is posted to Amazon fees, and output VAT and input VAT are posted to VAT Control with 20.0% S. Sale and fee lines are entered at the net amount because that VAT code adds 20% on top. Stored tax is not used. Clearing is still reduced by the full VAT-inclusive fee. Postage is not split for VAT. Journals 6064 to 6073 are left as they are."
        : channel === "temu"
          ? "Each Temu order buyer gross and Temu service fee are treated as VAT-inclusive. VAT is one sixth of the buyer gross unless a journal is posted from Temu CSV tax, one sixth of the service fee, and one sixth of the Temu label charge. The net sale is posted to Temu sales, the net fee is posted to Temu fees, and the net label is posted to shipping and delivery. Output VAT, fee input VAT and postage input VAT use 20.0% S. TaxLines in TxnTaxDetail are merged by tax rate. Clearing is reduced by the full VAT-inclusive fee. Temu labels also reduce clearing; third-party flat labels and the #2127 off-balance label are credited to tstrade (3312). A Temu refund equal to the full Order Payment is a full refund: the original sale is posted, then a full reversal that keeps postage unless the CSV shows a label refund. Partial Temu refunds post the original sale, then a partial reversal from the CSV refund-row gross, with VAT as the pence-rounded 1/6 of that refunded gross, and keep postage. Platform discounts are not folded into fees. The inactive temu account is never used."
          : "Each eBay order price, seller fee and ad fee are treated as VAT-inclusive. VAT is one sixth of the price, one sixth of the seller fee, and one sixth of the ad fee. The net sale is posted to eBay sales, the net seller fee is posted to eBay fees, the net ad fee is posted to eBay advertising, and output VAT and input VAT are posted to VAT Control with 20.0% S. Sale, fee and advertising lines are entered at the net amount because that VAT code adds 20% on top. A zero ad fee is skipped. Stored tax is not used. Clearing is still reduced by the full VAT-inclusive seller fee and ad fee. Postage is not split for VAT. Journals 5458 and 5457 are left as they are.",
    postageClearingNote:
      channel === "temu"
        ? "Each Temu order journal debits Temu clearing for the buyer gross, then credits clearing for the VAT-inclusive service fee. Temu labels credit Temu clearing. Third-party flat labels and the #2127 off-balance label credit tstrade (3312). The clearing amount left on the order is buyer gross minus service fee, and minus the Temu label when Temu paid it."
        : "Each order journal debits the channel clearing account for the full VAT-inclusive price, then credits clearing for marketplace fees including ads and postage cost. The clearing amount left on the order is gross sale minus fees minus postage.",
    orders: ready,
    heldOrders,
    alreadyPosted,
    unidentifiedOrders,
    unidentifiedCount: unidentifiedOrders.length,
    payouts: payouts.filter((payout) => payout.status === "ready"),
    heldPayouts: payouts.filter((payout) => payout.status !== "ready"),
    totals: {
      readyOrders: ready.length,
      heldOrders: heldOrders.length,
      alreadyPosted: alreadyPosted.length,
      grossSale: roundMoney(ready.reduce((sum, order) => sum + order.grossSale, 0)),
      netSale: roundMoney(ready.reduce((sum, order) => sum + order.netSale, 0)),
      vatAmount: roundMoney(ready.reduce((sum, order) => sum + order.vatAmount, 0)),
      tax: roundMoney(ready.reduce((sum, order) => sum + order.tax, 0)),
      fees: roundMoney(ready.reduce((sum, order) => sum + (order.fees ?? 0), 0)),
      postage: roundMoney(
        ready.reduce((sum, order) => sum + (order.postage ?? 0), 0),
      ),
      clearingAmount: roundMoney(
        ready.reduce((sum, order) => sum + (order.clearingAmount ?? 0), 0),
      ),
    },
  };
}

async function postReadyOrders(orders: OrderJournalDraft[]): Promise<void> {
  if (orders.some((order) => order.channel === "temu")) {
    assertTemuQbPostingAllowed("postReadyOrders");
  }
  if (orders.some((order) => order.channel === "ebay")) {
    assertEbayQbPostingAllowed("postReadyOrders");
  }
  if (orders.some((order) => order.channel === "amazon")) {
    assertAmazonQbPostingAllowed("postReadyOrders");
  }
  const connection = await getStoredQuickbooksConnection();
  if (!connection) {
    throw new Error("QuickBooks is not connected.");
  }

  const companyName =
    connection.companyName?.trim() ||
    (await fetchQuickbooksCompanyName(connection.realmId));
  if (!companyName) {
    throw new Error("Could not read the connected QuickBooks company name.");
  }
  if (companyName.toLowerCase() !== QUICKBOOKS_COMPANY_NAME.toLowerCase()) {
    throw new Error(
      `Connected QuickBooks company is ${companyName}, not ${QUICKBOOKS_COMPANY_NAME}.`,
    );
  }
  if (!connection.companyName) {
    await updateQuickbooksCompanyName(companyName);
  }

  const accounts = await fetchQuickbooksAccounts();
  const taxCodes = await fetchQuickbooksTaxCodes();
  for (const order of orders) {
    const result = await postJournalWithRetry(order.docNumber, {
      findJournalEntryByDocNumber,
      isAlreadyPosted: () =>
        isPostedOrder({
          channel: order.channel,
          marketplaceOrderId: order.marketplaceOrderId,
          entryKind: order.entryKind,
          docNumber: order.docNumber,
        }),
      createJournal: () =>
        createJournalEntry(buildOrderJournalPayload(order, accounts, taxCodes)),
      recordPosted: (journal) => recordPostedOrder(order, journal.Id),
    });
    if (!result.ok) {
      await notifyPipelineFailure({
        channel: order.channel,
        orderNumber: order.orderNumber,
        marketplaceOrderId: order.marketplaceOrderId,
        docNumber: order.docNumber,
        error: result.error,
        attempts: result.attempts,
      });
      throw new Error(
        `QuickBooks post failed for ${order.channel} ${order.orderNumber} after ${result.attempts} attempts: ${result.error}`,
      );
    }
  }
}

async function postReadyPayouts(
  payouts: ImportDryRunReport["payouts"],
): Promise<void> {
  if (payouts.length === 0) return;
  if (payouts.some((payout) => payout.channel === "temu")) {
    assertTemuQbPostingAllowed("postReadyPayouts");
  }
  const accounts = await fetchQuickbooksAccounts();
  for (const payout of payouts) {
    const docNumber = payoutDocNumber(payout);
    const result = await postJournalWithRetry(docNumber, {
      findJournalEntryByDocNumber,
      isAlreadyPosted: () =>
        isPostedPayout({
          channel: payout.channel,
          payoutId: payout.payoutId,
        }),
      createJournal: () =>
        createJournalEntry(buildPayoutJournalPayload(payout, accounts)),
      recordPosted: (journal) => recordPostedPayout(payout, journal.Id),
    });
    if (!result.ok) {
      await notifyPipelineFailure({
        channel: payout.channel,
        orderNumber: payout.payoutId,
        marketplaceOrderId: payout.payoutId,
        docNumber,
        error: result.error,
        attempts: result.attempts,
      });
      throw new Error(
        `QuickBooks payout post failed for ${payout.channel} ${payout.payoutId} after ${result.attempts} attempts: ${result.error}`,
      );
    }
  }
}
