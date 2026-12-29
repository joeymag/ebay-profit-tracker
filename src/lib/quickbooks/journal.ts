import {
  accountNamesMatch,
  isInactiveAccountName,
  STANDARD_VAT_CODE,
} from "@/lib/quickbooks/accounts";
import type { QuickbooksTaxCodeRef } from "@/lib/quickbooks/client";
import type { OrderJournalDraft, PayoutDraft } from "@/lib/quickbooks/import-types";
import { roundMoney } from "@/lib/quickbooks/money";

export type QuickbooksAccountRef = {
  Id: string;
  Name: string;
  Active?: boolean;
};

export type JournalEntryPayload = {
  DocNumber: string;
  TxnDate: string;
  PrivateNote: string;
  GlobalTaxCalculation?: "TaxExcluded" | "TaxInclusive";
  Line: Array<{
    Amount: number;
    DetailType: "JournalEntryLineDetail";
    Description: string;
    JournalEntryLineDetail: {
      PostingType: "Debit" | "Credit";
      AccountRef: { value: string; name: string };
      TaxCodeRef?: { value: string; name: string };
      TaxApplicableOn?: "Sales" | "Purchase";
      TaxAmount?: number;
    };
  }>;
  TxnTaxDetail?: {
    TxnTaxCodeRef?: { value: string };
    TaxLine: Array<{
      Amount: number;
      DetailType: "TaxLineDetail";
      TaxLineDetail: {
        TaxRateRef: { value: string };
        PercentBased: boolean;
        TaxPercent: number;
        NetAmountTaxable: number;
      };
    }>;
  };
};

export function resolveAccountId(
  accounts: QuickbooksAccountRef[],
  name: string,
): QuickbooksAccountRef {
  if (isInactiveAccountName(name)) {
    throw new Error(`Refusing to post to inactive account ${name}.`);
  }

  const match = accounts.find(
    (account) =>
      accountNamesMatch(account.Name, name) &&
      account.Active !== false &&
      !isInactiveAccountName(account.Name),
  );
  if (!match) {
    throw new Error(`Active QuickBooks account "${name}" was not found.`);
  }
  return match;
}

export function resolveTaxCode(
  taxCodes: QuickbooksTaxCodeRef[],
  name: string,
): QuickbooksTaxCodeRef {
  const match = taxCodes.find(
    (code) => code.Name === name && code.Active !== false,
  );
  if (!match) {
    throw new Error(`Active QuickBooks tax code "${name}" was not found.`);
  }
  return match;
}

function taxRateIdForLine(
  taxCode: QuickbooksTaxCodeRef,
  taxApplicableOn: "Sales" | "Purchase",
): string {
  const rateId =
    taxApplicableOn === "Purchase"
      ? taxCode.purchaseTaxRateId
      : taxCode.salesTaxRateId;
  if (!rateId) {
    throw new Error(
      `Tax code "${taxCode.Name}" has no ${taxApplicableOn.toLowerCase()} VAT rate.`,
    );
  }
  return rateId;
}

type JournalTaxLine = NonNullable<JournalEntryPayload["TxnTaxDetail"]>["TaxLine"][number];

export function mergeTaxLinesByRate(taxLines: JournalTaxLine[]): JournalTaxLine[] {
  const merged = new Map<string, JournalTaxLine>();
  const order: string[] = [];

  for (const line of taxLines) {
    const rateId = line.TaxLineDetail.TaxRateRef.value;
    const existing = merged.get(rateId);
    if (!existing) {
      merged.set(rateId, {
        Amount: roundMoney(line.Amount),
        DetailType: "TaxLineDetail",
        TaxLineDetail: {
          ...line.TaxLineDetail,
          NetAmountTaxable: roundMoney(line.TaxLineDetail.NetAmountTaxable),
        },
      });
      order.push(rateId);
      continue;
    }
    existing.Amount = roundMoney(existing.Amount + line.Amount);
    existing.TaxLineDetail.NetAmountTaxable = roundMoney(
      existing.TaxLineDetail.NetAmountTaxable + line.TaxLineDetail.NetAmountTaxable,
    );
  }

  return order.map((rateId) => merged.get(rateId) as JournalTaxLine);
}

export function buildOrderJournalPayload(
  draft: OrderJournalDraft,
  accounts: QuickbooksAccountRef[],
  taxCodes: QuickbooksTaxCodeRef[] = [],
): JournalEntryPayload {
  if (draft.lines.length === 0) {
    throw new Error(`Order ${draft.marketplaceOrderId} has no journal lines.`);
  }

  const taxableLines = draft.lines.filter((line) => line.taxCode);
  const resolvedTaxCodes = taxableLines.map((line) => {
    const taxCode = resolveTaxCode(taxCodes, line.taxCode as string);
    taxRateIdForLine(taxCode, line.taxApplicableOn ?? "Sales");
    return taxCode;
  });

  const payload: JournalEntryPayload = {
    DocNumber: draft.docNumber,
    TxnDate: draft.txnDate,
    PrivateNote: `${draft.channel} order ${draft.marketplaceOrderId} / ${draft.orderNumber}. Gross sale recorded separately from payout.`,
    Line: draft.lines.map((line) => {
      const account = resolveAccountId(accounts, line.account);
      const detail: JournalEntryPayload["Line"][number]["JournalEntryLineDetail"] =
        {
          PostingType: line.postingType,
          AccountRef: { value: account.Id, name: account.Name },
        };
      if (line.taxCode) {
        const taxCode = resolveTaxCode(taxCodes, line.taxCode);
        detail.TaxCodeRef = { value: taxCode.Id, name: taxCode.Name };
        detail.TaxApplicableOn = line.taxApplicableOn ?? "Sales";
        detail.TaxAmount = Math.abs(line.taxAmount ?? 0);
      }
      return {
        Amount: Math.abs(line.amount),
        DetailType: "JournalEntryLineDetail" as const,
        Description: line.description,
        JournalEntryLineDetail: detail,
      };
    }),
  };

  if (taxableLines.length > 0) {
    payload.GlobalTaxCalculation = "TaxExcluded";
    payload.TxnTaxDetail = {
      TxnTaxCodeRef: { value: resolvedTaxCodes[0].Id },
      TaxLine: mergeTaxLinesByRate(
        taxableLines.map((line, index) => {
          const taxCode = resolvedTaxCodes[index];
          const taxApplicableOn = line.taxApplicableOn ?? "Sales";
          const sign = line.postingType === "Credit" ? -1 : 1;
          return {
            Amount: sign * Math.abs(line.taxAmount ?? 0),
            DetailType: "TaxLineDetail" as const,
            TaxLineDetail: {
              TaxRateRef: { value: taxRateIdForLine(taxCode, taxApplicableOn) },
              PercentBased: true,
              TaxPercent: line.taxCode === STANDARD_VAT_CODE ? 20 : 0,
              NetAmountTaxable: sign * Math.abs(line.amount),
            },
          };
        }),
      ),
    };
  }

  return payload;
}

export function payoutDocNumber(draft: Pick<PayoutDraft, "channel" | "payoutId">): string {
  const prefix =
    draft.channel === "ebay" ? "EP" : draft.channel === "amazon" ? "AP" : "TP";
  return `${prefix}-${draft.payoutId}`.slice(0, 21);
}

export function buildSubscriptionJournalPayload(
  draft: {
    docNumber: string;
    txnDate: string;
    description: string;
    privateNote: string | null;
    netAmount: number;
    vatAmount: number;
    grossAmount: number;
    debitAccount: string;
    creditAccount: string;
  },
  accounts: QuickbooksAccountRef[],
  taxCodes: QuickbooksTaxCodeRef[] = [],
): JournalEntryPayload {
  const taxCode = resolveTaxCode(taxCodes, STANDARD_VAT_CODE);
  const debit = resolveAccountId(accounts, draft.debitAccount);
  const credit = resolveAccountId(accounts, draft.creditAccount);
  return {
    DocNumber: draft.docNumber,
    TxnDate: draft.txnDate,
    PrivateNote: draft.privateNote ?? draft.description,
    GlobalTaxCalculation: "TaxExcluded",
    Line: [
      {
        Amount: Math.abs(draft.netAmount),
        DetailType: "JournalEntryLineDetail",
        Description: draft.description,
        JournalEntryLineDetail: {
          PostingType: "Debit",
          AccountRef: { value: debit.Id, name: debit.Name },
          TaxCodeRef: { value: taxCode.Id, name: taxCode.Name },
          TaxApplicableOn: "Purchase",
          TaxAmount: Math.abs(draft.vatAmount),
        },
      },
      {
        Amount: Math.abs(draft.grossAmount),
        DetailType: "JournalEntryLineDetail",
        Description: draft.description,
        JournalEntryLineDetail: {
          PostingType: "Credit",
          AccountRef: { value: credit.Id, name: credit.Name },
        },
      },
    ],
    TxnTaxDetail: {
      TxnTaxCodeRef: { value: taxCode.Id },
      TaxLine: [
        {
          Amount: Math.abs(draft.vatAmount),
          DetailType: "TaxLineDetail",
          TaxLineDetail: {
            TaxRateRef: { value: taxRateIdForLine(taxCode, "Purchase") },
            PercentBased: true,
            TaxPercent: 20,
            NetAmountTaxable: Math.abs(draft.netAmount),
          },
        },
      ],
    },
  };
}

export function buildPayoutJournalPayload(
  draft: PayoutDraft,
  accounts: QuickbooksAccountRef[],
): JournalEntryPayload {
  if (!draft.bankAccount || draft.amount == null || draft.lines.length === 0) {
    throw new Error(`Payout ${draft.payoutId} is not ready to post.`);
  }

  return {
    DocNumber: payoutDocNumber(draft),
    TxnDate: (draft.paidAt ?? new Date().toISOString()).slice(0, 10),
    PrivateNote: `${draft.channel} payout ${draft.payoutId}. Payout moved from clearing to bank; not recorded as income.`,
    Line: draft.lines.map((line) => {
      const account = resolveAccountId(accounts, line.account);
      return {
        Amount: Math.abs(line.amount),
        DetailType: "JournalEntryLineDetail" as const,
        Description: line.description,
        JournalEntryLineDetail: {
          PostingType: line.postingType,
          AccountRef: { value: account.Id, name: account.Name },
        },
      };
    }),
  };
}
