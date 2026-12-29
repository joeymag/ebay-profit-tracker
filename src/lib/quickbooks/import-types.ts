import type { ImportChannel } from "@/lib/quickbooks/accounts";

export type OrderImportStatus = "ready" | "held" | "already_posted" | "reversal";

export type JournalLineDraft = {
  postingType: "Debit" | "Credit";
  account: string;
  amount: number;
  description: string;
  taxCode?: string;
  taxApplicableOn?: "Sales" | "Purchase";
  taxAmount?: number;
};

export type OrderJournalDraft = {
  channel: ImportChannel;
  marketplaceOrderId: string;
  shopifyId: number;
  orderNumber: string;
  createdAt?: string;
  txnDate: string;
  docNumber: string;
  entryKind: "sale" | "reversal";
  currency: string;
  grossSale: number;
  netSale: number;
  vatAmount: number;
  tax: number;
  shippingCharged: number;
  fees: number | null;
  netFees: number | null;
  feeVatAmount: number | null;
  adsFee: number | null;
  adsNet: number | null;
  adsVatAmount: number | null;
  postage: number | null;
  postageNet: number | null;
  postageVatAmount: number | null;
  postageSource: "temu_label" | "third_party_flat" | "temu_label_off_balance" | null;
  reversePostage: boolean;
  clearingAmount: number | null;
  salesAccount: string;
  feesAccount: string;
  advertisingAccount: string | null;
  postageAccount: string;
  clearingAccount: string;
  vatAccount: string | null;
  vatCode: string | null;
  lines: JournalLineDraft[];
  status: OrderImportStatus;
  holdReasons: string[];
  notes: string[];
};

export type UnidentifiedOrder = {
  shopifyId: number;
  orderNumber: string;
  createdAt: string;
  tags: string | null;
  revenue: number;
  currency: string;
  financialStatus: string;
};

export type PayoutDraft = {
  channel: ImportChannel;
  payoutId: string;
  paidAt: string | null;
  amount: number | null;
  currency: string;
  bankAccount: string | null;
  matchedOrderIds: string[];
  status: "ready" | "held" | "already_posted";
  holdReasons: string[];
  lines: JournalLineDraft[];
};

export type ImportDryRunReport = {
  ok: true;
  dryRun: boolean;
  postingLocked: boolean;
  companyName: string | null;
  quickbooksConnected: boolean;
  channel: ImportChannel | "all";
  batchSize: number;
  generatedAt: string;
  vatNote: string;
  postageClearingNote: string;
  orders: OrderJournalDraft[];
  heldOrders: OrderJournalDraft[];
  alreadyPosted: OrderJournalDraft[];
  unidentifiedOrders: UnidentifiedOrder[];
  unidentifiedCount: number;
  payouts: PayoutDraft[];
  heldPayouts: PayoutDraft[];
  totals: {
    readyOrders: number;
    heldOrders: number;
    alreadyPosted: number;
    grossSale: number;
    netSale: number;
    vatAmount: number;
    tax: number;
    fees: number;
    postage: number;
    clearingAmount: number;
  };
};
