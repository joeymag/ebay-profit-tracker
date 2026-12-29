import {
  CHANNEL_ACCOUNTS,
  EBAY_ADVERTISING_ACCOUNT,
  POSTAGE_ACCOUNT,
  STANDARD_VAT_CODE,
  TEMU_BANK_POSTAGE_ACCOUNT,
  VAT_CONTROL_ACCOUNT,
  type ImportChannel,
} from "@/lib/quickbooks/accounts";
import type {
  JournalLineDraft,
  OrderJournalDraft,
} from "@/lib/quickbooks/import-types";
import {
  asMoney,
  moneyOrZero,
  roundMoney,
  splitInclusiveStandardVat,
} from "@/lib/quickbooks/money";
import {
  isEbayRefundReversalHold,
  isPreIncorporationOrder,
} from "@/lib/pipeline/hold-rules";
import { isAmazonFeesPostageInScope } from "@/lib/orders/amazon-fees-postage-cutoff";

export type SourceOrder = {
  shopifyId: number;
  orderNumber: string;
  createdAt: string;
  cancelledAt: string | null;
  financialStatus: string;
  ebayOrderId: string | null;
  amazonOrderId: string | null;
  temuOrderId: string | null;
  currency: string;
  revenue: number;
  refundAmount?: number | null;
  subtotal: number;
  tax: number;
  shippingCharged: number;
  shippingLabelCost: number | null;
  ebayFeesActual: number | null;
  ebayAdsFeeActual: number | null;
  amazonFeesActual?: number | null;
  amazonAdsFeeActual?: number | null;
  amazonLabelStatus?: "deferred" | "released" | null;
  amazonFba?: boolean | null;
  amazonPostageSource?: string | null;
  temuFeesActual?: number | null;
  temuAdsFeeActual?: number | null;
  temuAdjustmentActual?: number | null;
  temuPayoutActual?: number | null;
  temuRetailGross?: number | null;
  temuSettledAt?: string | null;
  temuBuyerGross?: number | null;
  temuServiceFee?: number | null;
  temuLabelGross?: number | null;
  temuSettlementTax?: number | null;
  temuPlatformDiscount?: number | null;
  temuPostageSource?:
    | "temu_label"
    | "third_party_flat"
    | "temu_label_off_balance"
    | null;
  temuLabelRefund?: boolean | null;
  temuRefundGross?: number | null;
  temuRefundFee?: number | null;
  temuRefundTax?: number | null;
  temuRefundPayout?: number | null;
  temuRefundRetail?: number | null;
  temuRefundShipping?: number | null;
  temuRefundProductTax?: number | null;
  temuRefundShippingTax?: number | null;
  temuUseCsvSaleTax?: boolean | null;
};

export const TEMU_THIRD_PARTY_LABEL_GROSS = 2.69;

const FULL_REFUND_STATUSES = new Set(["refunded", "voided"]);

export function identifyChannel(order: SourceOrder): ImportChannel | null {
  if (order.ebayOrderId?.trim()) return "ebay";
  if (order.amazonOrderId?.trim()) return "amazon";
  if (order.temuOrderId?.trim()) return "temu";
  return null;
}

export function marketplaceOrderId(
  order: SourceOrder,
  channel: ImportChannel,
): string | null {
  if (channel === "ebay") return order.ebayOrderId?.trim() || null;
  if (channel === "amazon") return order.amazonOrderId?.trim() || null;
  return order.temuOrderId?.trim() || null;
}

export function temuPostagePaidFromBank(
  postageSource: SourceOrder["temuPostageSource"],
): boolean {
  return (
    postageSource === "third_party_flat" ||
    postageSource === "temu_label_off_balance"
  );
}

export function temuRefundGrossAmount(order: SourceOrder): number {
  return Math.abs(asMoney(order.temuRefundGross) ?? 0);
}

export function isTemuPartialRefund(order: SourceOrder): boolean {
  if (!order.temuOrderId?.trim()) return false;
  if (isTemuFullRefund(order)) return false;
  const paymentGross =
    asMoney(order.temuBuyerGross) ?? moneyOrZero(order.revenue);
  const refundGross = temuRefundGrossAmount(order);
  if (refundGross > 0.009 && paymentGross > 0 && refundGross + 0.009 < paymentGross) {
    return true;
  }
  const refundPayout = Math.abs(asMoney(order.temuRefundPayout) ?? 0);
  const paymentPayout = Math.abs(asMoney(order.temuPayoutActual) ?? 0);
  return (
    refundPayout > 0.009 &&
    paymentPayout > 0 &&
    refundPayout + 0.009 < paymentPayout &&
    refundGross + 0.009 < paymentGross
  );
}

export function isTemuFullRefund(order: SourceOrder): boolean {
  if (!order.temuOrderId?.trim()) return false;
  const paymentGross =
    asMoney(order.temuBuyerGross) ?? moneyOrZero(order.revenue);
  const refundGross = temuRefundGrossAmount(order);
  if (
    refundGross > 0.009 &&
    paymentGross > 0 &&
    refundGross + 0.009 >= paymentGross
  ) {
    return true;
  }
  const refundPayout = Math.abs(asMoney(order.temuRefundPayout) ?? 0);
  const paymentPayout = Math.abs(asMoney(order.temuPayoutActual) ?? 0);
  return (
    refundPayout > 0.009 &&
    paymentPayout > 0 &&
    refundPayout + 0.009 >= paymentPayout &&
    (refundGross <= 0.009 || refundGross + 0.009 >= paymentGross)
  );
}

export function isPartialRefund(order: SourceOrder): boolean {
  if (isTemuFullRefund(order)) return false;
  if (isTemuPartialRefund(order)) return true;
  const status = order.financialStatus.trim().toLowerCase();
  const refundAmount = Number(order.refundAmount ?? 0);
  if (status === "partially_refunded") {
    return refundAmount + 0.009 < order.revenue;
  }
  return refundAmount > 0.009 && refundAmount + 0.009 < order.revenue;
}

export function isRefundOrCancel(order: SourceOrder): boolean {
  if (isTemuPartialRefund(order)) return false;
  if (isTemuFullRefund(order)) return true;
  if (order.cancelledAt) return true;
  const status = order.financialStatus.trim().toLowerCase();
  if (FULL_REFUND_STATUSES.has(status)) return true;
  const refundAmount = Number(order.refundAmount ?? 0);
  return refundAmount > 0 && refundAmount + 0.009 >= order.revenue;
}

function feesForChannel(
  order: SourceOrder,
  channel: ImportChannel,
): { fees: number | null; sellingFees: number | null; adsFee: number | null } {
  if (channel === "ebay") {
    const sellingFees = asMoney(order.ebayFeesActual);
    const adsFee = asMoney(order.ebayAdsFeeActual);
    return {
      sellingFees,
      fees:
        sellingFees != null && adsFee != null
          ? roundMoney(sellingFees + adsFee)
          : sellingFees,
      adsFee,
    };
  }
  if (channel === "amazon") {
    const fees = asMoney(order.amazonFeesActual);
    return {
      fees,
      sellingFees: fees,
      adsFee: asMoney(order.amazonAdsFeeActual),
    };
  }
  const settlementFee = asMoney(order.temuServiceFee);
  const fees = settlementFee ?? asMoney(order.temuFeesActual);
  return {
    fees,
    sellingFees: fees,
    adsFee: asMoney(order.temuAdsFeeActual),
  };
}

function docNumber(
  channel: ImportChannel,
  marketplaceId: string,
  entryKind: "sale" | "reversal",
): string {
  const prefix =
    entryKind === "reversal"
      ? channel === "ebay"
        ? "ER"
        : channel === "amazon"
          ? "AR"
          : "TR"
      : channel === "ebay"
        ? "EB"
        : channel === "amazon"
          ? "AM"
          : "TM";
  // QuickBooks DocNumber is 21 characters. Amazon order ids are 19, so the
  // sale/reversal prefix is two letters with no extra hyphen.
  if (channel === "amazon") {
    return `${prefix}${marketplaceId}`.slice(0, 21);
  }
  return `${prefix}-${marketplaceId}`.slice(0, 21);
}

function saleLines(input: {
  channel: ImportChannel;
  marketplaceOrderId: string;
  grossSale: number;
  netSale: number;
  vatAmount: number;
  fees: number;
  sellingFees: number;
  netFees: number;
  feeVatAmount: number;
  adsFee: number | null;
  adsNet: number;
  adsVatAmount: number;
  postage: number;
  postageNet?: number;
  postageVatAmount?: number;
  postageCreditAccount?: string;
}): JournalLineDraft[] {
  const accounts = CHANNEL_ACCOUNTS[input.channel];
  const appliesStandardVat =
    input.channel === "ebay" ||
    input.channel === "amazon" ||
    input.channel === "temu";
  const salesLine: JournalLineDraft = {
    postingType: "Credit",
    account: accounts.sales,
    amount: input.netSale,
    description: appliesStandardVat
      ? `Net sale ${input.marketplaceOrderId}`
      : `Gross sale ${input.marketplaceOrderId}`,
  };
  if (appliesStandardVat && input.vatAmount !== 0) {
    salesLine.taxCode = STANDARD_VAT_CODE;
    salesLine.taxApplicableOn = "Sales";
    salesLine.taxAmount = input.vatAmount;
  }

  const lines: JournalLineDraft[] = [
    {
      postingType: "Debit",
      account: accounts.clearing,
      amount: input.grossSale,
      description: `Gross sale ${input.marketplaceOrderId}`,
    },
    salesLine,
  ];

  const sellingFees =
    input.channel === "ebay" ? input.sellingFees : input.fees;
  if (sellingFees !== 0) {
    const adsNote =
      input.channel !== "ebay" && input.adsFee != null && input.adsFee > 0
        ? ` including ads ${input.adsFee.toFixed(2)}`
        : "";
    const feeLine: JournalLineDraft = {
      postingType: "Debit",
      account: accounts.fees,
      amount: input.netFees,
      description: appliesStandardVat
        ? `Net marketplace fees${adsNote} ${input.marketplaceOrderId}`
        : `Marketplace fees${adsNote} ${input.marketplaceOrderId}`,
    };
    if (appliesStandardVat && input.feeVatAmount !== 0) {
      feeLine.taxCode = STANDARD_VAT_CODE;
      feeLine.taxApplicableOn = "Purchase";
      feeLine.taxAmount = input.feeVatAmount;
    }
    lines.push(feeLine, {
      postingType: "Credit",
      account: accounts.clearing,
      amount: sellingFees,
      description: `Marketplace fees ${input.marketplaceOrderId}`,
    });
  }

  if (
    input.channel === "ebay" &&
    input.adsFee != null &&
    input.adsFee !== 0 &&
    accounts.advertising
  ) {
    const adsLine: JournalLineDraft = {
      postingType: "Debit",
      account: accounts.advertising,
      amount: input.adsNet,
      description: `Net eBay advertising ${input.marketplaceOrderId}`,
    };
    if (input.adsVatAmount !== 0) {
      adsLine.taxCode = STANDARD_VAT_CODE;
      adsLine.taxApplicableOn = "Purchase";
      adsLine.taxAmount = input.adsVatAmount;
    }
    lines.push(adsLine, {
      postingType: "Credit",
      account: accounts.clearing,
      amount: input.adsFee,
      description: `eBay advertising ${input.marketplaceOrderId}`,
    });
  }

  if (input.postage !== 0) {
    const postageNet = input.postageNet ?? input.postage;
    const postageVatAmount = input.postageVatAmount ?? 0;
    const postageLine: JournalLineDraft = {
      postingType: "Debit",
      account: POSTAGE_ACCOUNT,
      amount: postageNet,
      description:
        postageVatAmount !== 0
          ? `Net postage cost ${input.marketplaceOrderId}`
          : `Postage cost ${input.marketplaceOrderId}`,
    };
    if (postageVatAmount !== 0) {
      postageLine.taxCode = STANDARD_VAT_CODE;
      postageLine.taxApplicableOn = "Purchase";
      postageLine.taxAmount = postageVatAmount;
    }
    lines.push(postageLine);
    lines.push({
      postingType: "Credit",
      account: input.postageCreditAccount ?? accounts.clearing,
      amount: input.postage,
      description: `Postage cost ${input.marketplaceOrderId}`,
    });
  }

  return lines;
}

function reverseLines(lines: JournalLineDraft[]): JournalLineDraft[] {
  return lines.map((line) => ({
    ...line,
    postingType: line.postingType === "Debit" ? "Credit" : "Debit",
    description: `Reversal: ${line.description}`,
  }));
}

export function mapOrderToJournal(
  order: SourceOrder,
  options?: {
    alreadyPostedSale?: boolean;
    alreadyPostedReversal?: boolean;
    forceEntryKind?: "sale" | "reversal";
  },
): OrderJournalDraft | null {
  const channel = identifyChannel(order);
  if (!channel) return null;

  const marketplaceId = marketplaceOrderId(order, channel);
  if (!marketplaceId) return null;

  const accounts = CHANNEL_ACCOUNTS[channel];
  const currency = order.currency?.trim() || "GBP";
  const temuGross =
    channel === "temu"
      ? (asMoney(order.temuBuyerGross) ??
        Math.max(
          asMoney(order.temuRetailGross) ?? 0,
          moneyOrZero(order.revenue),
          asMoney(order.temuPayoutActual) ?? 0,
        ))
      : null;
  const paymentGross = temuGross ?? moneyOrZero(order.revenue);
  const tax = moneyOrZero(order.tax);
  const appliesStandardVat =
    channel === "ebay" || channel === "amazon" || channel === "temu";
  const shippingCharged = moneyOrZero(order.shippingCharged);
  const postageSource =
    channel === "temu" ? (order.temuPostageSource ?? null) : null;
  const postagePaidFromBank =
    channel === "temu" && temuPostagePaidFromBank(postageSource);
  const postageCreditAccount = postagePaidFromBank
    ? TEMU_BANK_POSTAGE_ACCOUNT
    : accounts.clearing;
  const postage =
    channel === "temu"
      ? asMoney(order.temuLabelGross)
      : channel === "amazon" &&
          order.amazonFba &&
          isAmazonFeesPostageInScope(order.createdAt)
        ? 0
        : asMoney(order.shippingLabelCost);
  const postageVatSplit =
    channel === "temu" && postage != null
      ? splitInclusiveStandardVat(postage)
      : { netSale: postage ?? 0, vatAmount: 0 };
  const reversePostage =
    channel !== "temu" || Boolean(order.temuLabelRefund);
  const paymentFees = feesForChannel(order, channel);
  const holdReasons: string[] = [];
  const notes: string[] = [];
  const refundOrCancel = isRefundOrCancel(order);
  const partialRefund = isPartialRefund(order);
  const temuPartial = channel === "temu" && isTemuPartialRefund(order);
  const entryKind =
    options?.forceEntryKind ??
    (refundOrCancel
      ? "reversal"
      : temuPartial && options?.alreadyPostedSale
        ? "reversal"
        : "sale");
  const partialReversal = temuPartial && entryKind === "reversal";
  const refundGross = temuRefundGrossAmount(order);
  const refundFee = Math.abs(asMoney(order.temuRefundFee) ?? 0);
  const refundTax = Math.abs(asMoney(order.temuRefundTax) ?? 0);
  const grossSale = partialReversal ? refundGross : paymentGross;
  const csvSaleTax =
    channel === "temu" &&
    !partialReversal &&
    Boolean(order.temuUseCsvSaleTax) &&
    asMoney(order.temuSettlementTax) != null
      ? Math.abs(asMoney(order.temuSettlementTax) ?? 0)
      : null;
  const vatSplit = partialReversal
    ? splitInclusiveStandardVat(grossSale)
    : csvSaleTax != null
      ? {
          vatAmount: csvSaleTax,
          netSale: roundMoney(grossSale - csvSaleTax),
        }
      : appliesStandardVat
        ? splitInclusiveStandardVat(grossSale)
        : { netSale: grossSale, vatAmount: 0 };
  const { netSale, vatAmount } = vatSplit;
  const fees = partialReversal ? refundFee : paymentFees.fees;
  const sellingFees = partialReversal ? refundFee : paymentFees.sellingFees;
  const adsFee = partialReversal ? null : paymentFees.adsFee;
  const feeAmountForVat = channel === "ebay" ? sellingFees : fees;
  const feeVatSplit =
    appliesStandardVat && feeAmountForVat != null
      ? splitInclusiveStandardVat(feeAmountForVat)
      : { netSale: feeAmountForVat ?? 0, vatAmount: 0 };
  const netFees = feeAmountForVat == null ? null : feeVatSplit.netSale;
  const feeVatAmount = feeAmountForVat == null ? null : feeVatSplit.vatAmount;
  const adsVatSplit =
    channel === "ebay" && adsFee != null
      ? splitInclusiveStandardVat(adsFee)
      : { netSale: adsFee ?? 0, vatAmount: 0 };
  const adsNet = adsFee == null ? null : adsVatSplit.netSale;
  const adsVatAmount = adsFee == null ? null : adsVatSplit.vatAmount;

  if (currency !== "GBP") {
    holdReasons.push(`Currency is ${currency}, not GBP. Amounts were not converted.`);
  }
  if (isPreIncorporationOrder({ orderNumber: order.orderNumber, createdAt: order.createdAt })) {
    holdReasons.push(
      "This order is before incorporation on 27 June 2026, so it was held and not posted.",
    );
  }
  if (fees == null) {
    holdReasons.push(
      channel === "ebay"
        ? "eBay fees are missing, so a zero fee was not posted."
        : `${channel} fee amount is missing, so a zero fee was not posted.`,
    );
  }
  if (channel === "ebay" && adsFee == null) {
    holdReasons.push(
      "eBay ad fee is missing, so a missing ad fee was not treated as zero.",
    );
  }
  if (postage == null) {
    holdReasons.push(
      channel === "temu"
        ? "Temu shipping label purchase is missing, so the postage line was held."
        : "Postage cost is missing, so the postage line was held.",
    );
  }
  if (
    channel === "amazon" &&
    order.amazonLabelStatus === "deferred" &&
    isAmazonFeesPostageInScope(order.createdAt)
  ) {
    holdReasons.push(
      "Amazon label charge is still deferred, so the postage amount was not treated as final.",
    );
  }
  if (channel === "temu" && asMoney(order.temuPayoutActual) == null) {
    holdReasons.push(
      "Temu settled Order Payment is missing, so the order was held instead of estimating a fee.",
    );
  }
  if (channel === "temu" && !order.temuSettledAt) {
    holdReasons.push(
      "Temu has not settled this order yet, so it was held until the Order Payment exists.",
    );
  }
  if (channel === "temu" && asMoney(order.temuBuyerGross) == null) {
    holdReasons.push(
      "Temu buyer gross from the settled Order Payment columns is missing, so the gross sale was not taken from an estimated marketplace rate.",
    );
  }
  if (
    channel === "temu" &&
    asMoney(order.temuSettlementTax) != null &&
    Math.abs(vatAmount - (asMoney(order.temuSettlementTax) ?? 0)) > 0.011
  ) {
    notes.push(
      `Output VAT ${vatAmount.toFixed(2)} differs from Temu Product Tax + Shipping Tax ${(asMoney(order.temuSettlementTax) ?? 0).toFixed(2)} by more than 1p.`,
    );
  }
  if (channel === "temu" && postage != null) {
    notes.push(
      postageSource === "third_party_flat"
        ? `No Temu label is in the Finance report, so postage is the third-party flat ${postage.toFixed(2)} VAT-inclusive (source third_party_flat). Net postage ${postageVatSplit.netSale.toFixed(2)} is posted to ${POSTAGE_ACCOUNT} with ${STANDARD_VAT_CODE} purchase VAT ${postageVatSplit.vatAmount.toFixed(2)}. The VAT-inclusive label is credited to ${TEMU_BANK_POSTAGE_ACCOUNT} because it was paid from the bank.`
        : postageSource === "temu_label_off_balance"
          ? `Manual postage override: Temu label bought outside the balance, ${postage.toFixed(2)} VAT-inclusive (source temu_label_off_balance). Net postage ${postageVatSplit.netSale.toFixed(2)} is posted to ${POSTAGE_ACCOUNT} with ${STANDARD_VAT_CODE} purchase VAT ${postageVatSplit.vatAmount.toFixed(2)}. The VAT-inclusive label is credited to ${TEMU_BANK_POSTAGE_ACCOUNT} because it was paid from the bank.`
          : `Temu label ${postage.toFixed(2)} is VAT-inclusive (source temu_label). Net postage ${postageVatSplit.netSale.toFixed(2)} is posted to ${POSTAGE_ACCOUNT} with ${STANDARD_VAT_CODE} purchase VAT ${postageVatSplit.vatAmount.toFixed(2)}. Clearing is reduced by the full VAT-inclusive label.`,
    );
  }
  if (channel === "temu" && (asMoney(order.temuPlatformDiscount) ?? 0) !== 0) {
    notes.push(
      `Platform discount ${Math.abs(asMoney(order.temuPlatformDiscount) ?? 0).toFixed(2)} is included in the buyer gross and is not treated as a Temu fee.`,
    );
  }
  if (partialReversal) {
    notes.push(
      `Partial refund reversal uses the CSV refund-row gross ${grossSale.toFixed(2)} (retail ${Math.abs(asMoney(order.temuRefundRetail) ?? 0).toFixed(2)} + shipping ${Math.abs(asMoney(order.temuRefundShipping) ?? 0).toFixed(2)} + product tax ${Math.abs(asMoney(order.temuRefundProductTax) ?? 0).toFixed(2)} + shipping tax ${Math.abs(asMoney(order.temuRefundShippingTax) ?? 0).toFixed(2)}). VAT ${vatAmount.toFixed(2)} is the pence-rounded 1/6 of that refunded gross, not the CSV refund tax ${refundTax.toFixed(2)}. Net ${netSale.toFixed(2)}. Fee ${(fees ?? 0).toFixed(2)} is split by the importer as net ${(netFees ?? 0).toFixed(2)} + VAT ${(feeVatAmount ?? 0).toFixed(2)}. Postage is kept.`,
    );
  }
  if (csvSaleTax != null) {
    notes.push(
      `Sale VAT ${vatAmount.toFixed(2)} is Temu CSV Product Tax + Shipping Tax. Net sale ${netSale.toFixed(2)} is gross ${grossSale.toFixed(2)} minus that CSV tax.`,
    );
  }
  if (appliesStandardVat) {
    notes.push(
      csvSaleTax != null
        ? `Order price ${grossSale.toFixed(2)} is VAT-inclusive. VAT ${vatAmount.toFixed(2)} is taken from the Temu CSV. Net sale ${netSale.toFixed(2)} is posted to ${accounts.sales}. VAT is posted to VAT Control with ${STANDARD_VAT_CODE}. The sale line is entered at the net amount because that VAT code adds 20% on top.`
        : `Order price ${grossSale.toFixed(2)} is VAT-inclusive. VAT is one sixth of that price: ${vatAmount.toFixed(2)}. Net sale ${netSale.toFixed(2)} is posted to ${accounts.sales}. VAT is posted to VAT Control with ${STANDARD_VAT_CODE}. The sale line is entered at the net amount because that VAT code adds 20% on top.`,
    );
    notes.push(
      csvSaleTax != null
        ? `Stored tax is ${tax.toFixed(2)}. This journal uses Temu CSV tax ${vatAmount.toFixed(2)}.`
        : `Stored tax is ${tax.toFixed(2)} and was not used. VAT was calculated from the VAT-inclusive order price.`,
    );
    const vatAddedOnTop = roundMoney(netSale * 0.2);
    if (vatAddedOnTop !== vatAmount) {
      notes.push(
        `Twenty percent of the net sale is ${vatAddedOnTop.toFixed(2)}, which differs from one sixth of the gross price (${vatAmount.toFixed(2)}) after rounding. The journal uses the one-sixth VAT amount.`,
      );
    }
    if (feeAmountForVat != null && netFees != null && feeVatAmount != null) {
      notes.push(
        `Marketplace fees ${feeAmountForVat.toFixed(2)} are VAT-inclusive. VAT is one sixth of that fee: ${feeVatAmount.toFixed(2)}. Net fees ${netFees.toFixed(2)} are posted to ${accounts.fees}. Input VAT is posted to VAT Control with ${STANDARD_VAT_CODE}. The fee line is entered at the net amount because that VAT code adds 20% on top. Clearing is still reduced by the full VAT-inclusive fee.`,
      );
      const feeVatAddedOnTop = roundMoney(netFees * 0.2);
      if (feeVatAddedOnTop !== feeVatAmount) {
        notes.push(
          `Twenty percent of the net fees is ${feeVatAddedOnTop.toFixed(2)}, which differs from one sixth of the gross fee (${feeVatAmount.toFixed(2)}) after rounding. The journal uses the one-sixth VAT amount.`,
        );
      }
    }
    if (
      channel === "ebay" &&
      adsFee != null &&
      adsFee !== 0 &&
      adsNet != null &&
      adsVatAmount != null
    ) {
      notes.push(
        `eBay ad fees ${adsFee.toFixed(2)} are VAT-inclusive. VAT is one sixth of that fee: ${adsVatAmount.toFixed(2)}. Net advertising ${adsNet.toFixed(2)} is posted to ${accounts.advertising ?? EBAY_ADVERTISING_ACCOUNT}. Input VAT is posted to VAT Control with ${STANDARD_VAT_CODE}. The advertising line is entered at the net amount because that VAT code adds 20% on top. Clearing is still reduced by the full VAT-inclusive ad fee.`,
      );
      const adsVatAddedOnTop = roundMoney(adsNet * 0.2);
      if (adsVatAddedOnTop !== adsVatAmount) {
        notes.push(
          `Twenty percent of the net advertising fee is ${adsVatAddedOnTop.toFixed(2)}, which differs from one sixth of the gross ad fee (${adsVatAmount.toFixed(2)}) after rounding. The journal uses the one-sixth VAT amount.`,
        );
      }
    }
  } else if (tax !== 0) {
    notes.push(
      `Stored tax is ${tax.toFixed(2)}. VAT Control was not changed because VAT treatment is unconfirmed.`,
    );
  } else {
    notes.push("Stored tax is 0.00. VAT Control was not changed.");
  }
  notes.push(
    `Shipping charged to the customer is ${shippingCharged.toFixed(2)}, kept separate from postage cost.`,
  );
  if (adsFee != null) {
    notes.push(
      channel === "ebay"
        ? adsFee === 0
          ? "eBay ad fee is 0.00, so no eBay advertising line was added."
          : `eBay ad fees posted separately to ${accounts.advertising ?? EBAY_ADVERTISING_ACCOUNT}: ${adsFee.toFixed(2)}.`
        : `Ad fees included in marketplace fees: ${adsFee.toFixed(2)}.`,
    );
  }

  const postageForClearing =
    postagePaidFromBank ||
    (entryKind === "reversal" && channel === "temu" && !reversePostage) ||
    partialReversal
      ? 0
      : postage;
  const clearingAmount =
    fees != null && postage != null
      ? roundMoney(grossSale - fees - (postageForClearing ?? 0))
      : null;

  if (clearingAmount != null && clearingAmount < 0) {
    notes.push(
      `Clearing amount is negative (${clearingAmount.toFixed(2)}) because fees and postage exceed the gross sale.`,
    );
  }

  if (partialRefund && !temuPartial) {
    holdReasons.push(
      "Partial refund needs review before a QuickBooks reversal is posted.",
    );
  }
  if (temuPartial && refundGross <= 0.009) {
    holdReasons.push(
      "Partial refund is missing the CSV refund-row gross, so the reversal was held.",
    );
  }
  if (temuPartial && entryKind === "sale") {
    notes.push(
      "This Temu order is only partly refunded, so the original Order Payment is posted as a normal sale. A later partial reversal uses the CSV refund row and keeps postage.",
    );
  }
  if (
    (refundOrCancel || temuPartial) &&
    entryKind === "reversal" &&
    !options?.alreadyPostedSale
  ) {
    holdReasons.push(
      "Cancelled or refunded order has no original posted sale to reverse.",
    );
  }
  if (
    channel === "ebay" &&
    entryKind === "reversal" &&
    isEbayRefundReversalHold(order.ebayOrderId)
  ) {
    holdReasons.push(
      "This eBay order was posted net of a refund, so the automatic reversal is held for manual review.",
    );
  }

  const alreadyPosted =
    entryKind === "sale"
      ? Boolean(options?.alreadyPostedSale)
      : Boolean(options?.alreadyPostedReversal);

  const canBuildLines =
    holdReasons.length === 0 && fees != null && postage != null;
  const salePostage = postage ?? 0;
  const reversalPostage =
    partialReversal || (channel === "temu" && !reversePostage) ? 0 : salePostage;
  const lines = canBuildLines
    ? entryKind === "reversal"
      ? reverseLines(
          saleLines({
            channel,
            marketplaceOrderId: marketplaceId,
            grossSale,
            netSale,
            vatAmount,
            fees,
            sellingFees: sellingFees ?? 0,
            netFees: netFees ?? 0,
            feeVatAmount: feeVatAmount ?? 0,
            adsFee,
            adsNet: adsNet ?? 0,
            adsVatAmount: adsVatAmount ?? 0,
            postage: reversalPostage,
            postageNet:
              channel === "temu" && reversalPostage !== 0
                ? splitInclusiveStandardVat(reversalPostage).netSale
                : reversalPostage,
            postageVatAmount:
              channel === "temu" && reversalPostage !== 0
                ? splitInclusiveStandardVat(reversalPostage).vatAmount
                : 0,
            postageCreditAccount,
          }),
        )
      : saleLines({
          channel,
          marketplaceOrderId: marketplaceId,
          grossSale,
          netSale,
          vatAmount,
          fees,
          sellingFees: sellingFees ?? 0,
          netFees: netFees ?? 0,
          feeVatAmount: feeVatAmount ?? 0,
          adsFee,
          adsNet: adsNet ?? 0,
          adsVatAmount: adsVatAmount ?? 0,
          postage: salePostage,
          postageNet: channel === "temu" ? postageVatSplit.netSale : salePostage,
          postageVatAmount: channel === "temu" ? postageVatSplit.vatAmount : 0,
          postageCreditAccount,
        })
    : [];

  if (entryKind === "reversal" && channel === "temu" && (!reversePostage || partialReversal)) {
    notes.push(
      "Refund reversal keeps the postage cost because the Temu Finance report shows no label refund.",
    );
  }

  let status: OrderJournalDraft["status"] = "ready";
  if (partialRefund && !temuPartial) status = "held";
  else if (alreadyPosted) status = "already_posted";
  else if (holdReasons.length > 0) status = "held";
  else if (entryKind === "reversal") status = "reversal";

  return {
    channel,
    marketplaceOrderId: marketplaceId,
    shopifyId: order.shopifyId,
    orderNumber: order.orderNumber,
    createdAt: order.createdAt,
    txnDate: order.createdAt.slice(0, 10),
    docNumber: docNumber(channel, marketplaceId, entryKind),
    entryKind,
    currency,
    grossSale,
    netSale,
    vatAmount,
    tax,
    shippingCharged,
    fees,
    netFees,
    feeVatAmount,
    adsFee,
    adsNet,
    adsVatAmount,
    postage: entryKind === "reversal" ? reversalPostage : postage,
    postageNet:
      postage == null
        ? null
        : channel === "temu"
          ? entryKind === "reversal" && reversalPostage === 0
            ? 0
            : postageVatSplit.netSale
          : postage,
    postageVatAmount:
      postage == null
        ? null
        : channel === "temu"
          ? entryKind === "reversal" && reversalPostage === 0
            ? 0
            : postageVatSplit.vatAmount
          : 0,
    postageSource,
    reversePostage: entryKind === "reversal" ? reversePostage : false,
    clearingAmount,
    salesAccount: accounts.sales,
    feesAccount: accounts.fees,
    advertisingAccount: accounts.advertising ?? null,
    postageAccount: POSTAGE_ACCOUNT,
    clearingAccount: accounts.clearing,
    vatAccount: appliesStandardVat ? VAT_CONTROL_ACCOUNT : null,
    vatCode: appliesStandardVat ? STANDARD_VAT_CODE : null,
    lines,
    status,
    holdReasons,
    notes,
  };
}
