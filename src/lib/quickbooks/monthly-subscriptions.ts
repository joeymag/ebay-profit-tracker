import {
  CHANNEL_ACCOUNTS,
  QUICKBOOKS_COMPANY_NAME,
  SUBSCRIPTIONS_ACCOUNT,
  TEMU_BANK_POSTAGE_ACCOUNT,
} from "@/lib/quickbooks/accounts";
import { notifyPipelineFailure } from "@/lib/pipeline/failure-alerts";
import { postJournalWithRetry } from "@/lib/pipeline/post-retry";
import {
  createJournalEntry,
  fetchQuickbooksAccounts,
  fetchQuickbooksCompanyName,
  fetchQuickbooksTaxCodes,
  findJournalEntryByDocNumber,
} from "@/lib/quickbooks/client";
import { buildSubscriptionJournalPayload } from "@/lib/quickbooks/journal";
import { roundMoney } from "@/lib/quickbooks/money";
import {
  assertMonthlySubscriptionQbPostingAllowed,
  isMonthlySubscriptionQbPostingEnabled,
} from "@/lib/quickbooks/posting-switches";
import { getStoredQuickbooksConnection } from "@/lib/quickbooks/token-store";

export type SubscriptionKind = "ebay" | "amazon" | "shopify";

export type SubscriptionJournalDraft = {
  kind: SubscriptionKind;
  year: number;
  month: number;
  docNumber: string;
  txnDate: string;
  description: string;
  privateNote: string | null;
  netAmount: number;
  vatAmount: number;
  grossAmount: number;
  debitAccount: string;
  creditAccount: string;
  status: "ready" | "already_posted" | "held";
  holdReasons: string[];
  existingJournalId: string | null;
};

const START_YEAR = 2026;
const START_MONTH = 6;

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function lastDayOfMonth(year: number, month: number): string {
  const date = new Date(Date.UTC(year, month, 0));
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

function monthClosed(year: number, month: number, now = new Date()): boolean {
  const end = Date.UTC(year, month, 1);
  return now.getTime() >= end;
}

export function subscriptionDocNumber(
  kind: SubscriptionKind,
  year: number,
  month: number,
): string {
  const prefix = kind === "ebay" ? "EB-SUB" : kind === "amazon" ? "AM-SUB" : "SH-SUB";
  return `${prefix}-${year}-${pad(month)}`;
}

function amountsFor(kind: SubscriptionKind): {
  netAmount: number;
  vatAmount: number;
  grossAmount: number;
  description: string;
  privateNote: string | null;
  creditAccount: string;
} {
  if (kind === "ebay") {
    return {
      netAmount: 27,
      vatAmount: 5.4,
      grossAmount: 32.4,
      description: "eBay shop subscription, deducted from eBay payouts",
      privateNote: "eBay shop subscription, deducted from eBay payouts",
      creditAccount: CHANNEL_ACCOUNTS.ebay.clearing,
    };
  }
  if (kind === "amazon") {
    return {
      netAmount: 25,
      vatAmount: 5,
      grossAmount: 30,
      description: "Amazon store subscription, deducted from Amazon payouts",
      privateNote: null,
      creditAccount: CHANNEL_ACCOUNTS.amazon.clearing,
    };
  }
  return {
    netAmount: 20.83,
    vatAmount: 4.17,
    grossAmount: 25,
    description: "Shopify subscription, paid from tstrade account",
    privateNote: null,
    creditAccount: TEMU_BANK_POSTAGE_ACCOUNT,
  };
}

export function buildSubscriptionDrafts(now = new Date()): SubscriptionJournalDraft[] {
  const drafts: SubscriptionJournalDraft[] = [];
  let year = START_YEAR;
  let month = START_MONTH;
  const endYear = now.getUTCFullYear();
  const endMonth = now.getUTCMonth() + 1;

  while (year < endYear || (year === endYear && month <= endMonth)) {
    for (const kind of ["ebay", "amazon", "shopify"] as const) {
      const amounts = amountsFor(kind);
      const holdReasons: string[] = [];
      if (!monthClosed(year, month, now)) {
        holdReasons.push(
          `${year}-${pad(month)} is not month-end yet, so the subscription journal is held.`,
        );
      }
      drafts.push({
        kind,
        year,
        month,
        docNumber: subscriptionDocNumber(kind, year, month),
        txnDate: lastDayOfMonth(year, month),
        description: amounts.description,
        privateNote: amounts.privateNote,
        netAmount: amounts.netAmount,
        vatAmount: amounts.vatAmount,
        grossAmount: amounts.grossAmount,
        debitAccount: SUBSCRIPTIONS_ACCOUNT,
        creditAccount: amounts.creditAccount,
        status: holdReasons.length > 0 ? "held" : "ready",
        holdReasons,
        existingJournalId: null,
      });
    }
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }
  return drafts;
}

export async function dryRunMonthlySubscriptions(now = new Date()): Promise<{
  postingEnabled: boolean;
  drafts: SubscriptionJournalDraft[];
  ready: SubscriptionJournalDraft[];
  held: SubscriptionJournalDraft[];
  alreadyPosted: SubscriptionJournalDraft[];
}> {
  const drafts = buildSubscriptionDrafts(now);
  const connection = await getStoredQuickbooksConnection();
  if (connection) {
    for (const draft of drafts) {
      if (draft.status === "held") continue;
      try {
        const existing = await findJournalEntryByDocNumber(draft.docNumber);
        if (existing) {
          draft.status = "already_posted";
          draft.existingJournalId = existing.Id;
        }
      } catch {
        draft.holdReasons.push(
          "Could not check QuickBooks for an existing subscription journal, so this month was held.",
        );
        draft.status = "held";
      }
    }
  }

  return {
    postingEnabled: isMonthlySubscriptionQbPostingEnabled(),
    drafts,
    ready: drafts.filter((draft) => draft.status === "ready"),
    held: drafts.filter((draft) => draft.status === "held"),
    alreadyPosted: drafts.filter((draft) => draft.status === "already_posted"),
  };
}

export async function postReadyMonthlySubscriptions(
  drafts: SubscriptionJournalDraft[],
): Promise<void> {
  assertMonthlySubscriptionQbPostingAllowed("postReadyMonthlySubscriptions");
  const connection = await getStoredQuickbooksConnection();
  if (!connection) throw new Error("QuickBooks is not connected.");
  const companyName =
    connection.companyName?.trim() ||
    (await fetchQuickbooksCompanyName(connection.realmId));
  if (!companyName || companyName.toLowerCase() !== QUICKBOOKS_COMPANY_NAME.toLowerCase()) {
    throw new Error("Connected QuickBooks company is not TS TRADE SUPPLIES LTD.");
  }
  const accounts = await fetchQuickbooksAccounts();
  const taxCodes = await fetchQuickbooksTaxCodes();
  for (const draft of drafts) {
    if (draft.status !== "ready") continue;
    const result = await postJournalWithRetry(draft.docNumber, {
      findJournalEntryByDocNumber,
      isAlreadyPosted: async () =>
        Boolean(await findJournalEntryByDocNumber(draft.docNumber)),
      createJournal: () =>
        createJournalEntry(buildSubscriptionJournalPayload(draft, accounts, taxCodes)),
      recordPosted: async () => undefined,
    });
    if (!result.ok) {
      await notifyPipelineFailure({
        channel: "subscription",
        orderNumber: draft.docNumber,
        marketplaceOrderId: draft.kind,
        docNumber: draft.docNumber,
        error: result.error,
        attempts: result.attempts,
      });
      throw new Error(result.error);
    }
  }
}

export async function runMonthlySubscriptions(now = new Date()): Promise<{
  postingEnabled: boolean;
  dryRun: boolean;
  posted: number;
  drafts: SubscriptionJournalDraft[];
  ready: SubscriptionJournalDraft[];
  held: SubscriptionJournalDraft[];
  alreadyPosted: SubscriptionJournalDraft[];
}> {
  const report = await dryRunMonthlySubscriptions(now);
  if (!isMonthlySubscriptionQbPostingEnabled()) {
    return { ...report, dryRun: true, posted: 0 };
  }
  await postReadyMonthlySubscriptions(report.ready);
  return {
    ...report,
    dryRun: false,
    posted: report.ready.length,
    ready: [],
  };
}

export function subscriptionTotals(drafts: SubscriptionJournalDraft[]) {
  return {
    ready: drafts.filter((draft) => draft.status === "ready").length,
    held: drafts.filter((draft) => draft.status === "held").length,
    alreadyPosted: drafts.filter((draft) => draft.status === "already_posted").length,
    gross: roundMoney(
      drafts
        .filter((draft) => draft.status === "ready")
        .reduce((sum, draft) => sum + draft.grossAmount, 0),
    ),
  };
}
