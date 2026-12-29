import { roundMoney } from "@/lib/quickbooks/money";
import { parseCsvLine } from "@/lib/temu/settlement-csv";
import {
  temuGrossFromSettlementColumns,
  type TemuSettlementAmountColumns,
} from "@/lib/temu/settlement-amounts";

export type TemuReportsCsvRow = {
  dateTime: string;
  txnDate: string;
  transactionType: string;
  relatedId: string;
  orderId: string;
  orderItemId: string;
  sku: string;
  quantity: number;
  retailPrice: number;
  platformDiscount: number;
  sellerDiscount: number;
  serviceFee: number;
  platformIncentive: number;
  subtotal: number;
  shipping: number;
  platformIncentiveShipping: number;
  productTax: number;
  platformIncentiveTax: number;
  shippingTax: number;
  others: number;
  total: number;
  currency: string;
};

export type TemuReportsPaymentAggregate = TemuSettlementAmountColumns & {
  temuOrderId: string;
  payout: number;
  paymentRows: number;
};

export type TemuReportsRefundAggregate = TemuSettlementAmountColumns & {
  temuOrderId: string;
  payout: number;
  refundRows: number;
  quantity: number;
};

const MONTHS: Record<string, string> = {
  january: "01",
  february: "02",
  march: "03",
  april: "04",
  may: "05",
  june: "06",
  july: "07",
  august: "08",
  september: "09",
  october: "10",
  november: "11",
  december: "12",
};

function money(value: string | undefined): number {
  const amount = Number(String(value ?? "").replace(/,/g, ""));
  return Number.isFinite(amount) ? roundMoney(amount) : 0;
}

export function parseTemuReportsDate(value: string): string | null {
  const match = value
    .trim()
    .match(/^([A-Za-z]+)\s+(\d{1,2}),\s+(\d{4})(?:,|\s|$)/);
  if (!match) return null;
  const month = MONTHS[match[1]!.toLowerCase()];
  if (!month) return null;
  return `${match[3]}-${month}-${match[2]!.padStart(2, "0")}`;
}

export function splitTemuOrderIds(value: string): string[] {
  return value
    .split(",")
    .map((part) => part.trim())
    .filter((part) => /^PO-/i.test(part));
}

export function parseTemuReportsCsv(text: string): TemuReportsCsvRow[] {
  const lines = text
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return [];
  const header = parseCsvLine(lines[0]!).map((value) => value.toLowerCase());
  const idx = (name: string) => header.findIndex((value) => value === name);
  const dateIdx = idx("date/time");
  const typeIdx = idx("transaction type");
  const relatedIdx = idx("related id");
  const orderIdx = idx("order id");
  const itemIdx = idx("order item id");
  const skuIdx = idx("sku");
  const quantityIdx = idx("quantity");
  const retailIdx = idx("retail price");
  const discountIdx = idx("platform discount");
  const sellerIdx = idx("seller discount");
  const feeIdx = idx("service fee (tax incl.)");
  const incentiveIdx = idx("platform incentive");
  const subtotalIdx = idx("subtotal");
  const shippingIdx = idx("shipping");
  const incentiveShipIdx = idx("platform incentive - shipping");
  const productTaxIdx = idx("product tax");
  const incentiveTaxIdx = idx("platform incentive tax");
  const shippingTaxIdx = idx("shipping tax");
  const othersIdx = idx("others");
  const totalIdx = idx("total");
  const currencyIdx = idx("currency");
  if (dateIdx < 0 || typeIdx < 0 || relatedIdx < 0 || totalIdx < 0) {
    throw new Error("That file is not a Temu Finance settlement report CSV.");
  }

  const rows: TemuReportsCsvRow[] = [];
  for (const line of lines.slice(1)) {
    const cols = parseCsvLine(line);
    const dateTime = cols[dateIdx] ?? "";
    const txnDate = parseTemuReportsDate(dateTime);
    const transactionType = cols[typeIdx] ?? "";
    const relatedId = cols[relatedIdx] ?? "";
    if (!txnDate || !transactionType || !relatedId) continue;
    rows.push({
      dateTime,
      txnDate,
      transactionType,
      relatedId,
      orderId: orderIdx >= 0 ? (cols[orderIdx] ?? "") : "",
      orderItemId: itemIdx >= 0 ? (cols[itemIdx] ?? "") : "",
      sku: skuIdx >= 0 ? (cols[skuIdx] ?? "") : "",
      quantity: quantityIdx >= 0 ? money(cols[quantityIdx]) : 0,
      retailPrice: retailIdx >= 0 ? money(cols[retailIdx]) : 0,
      platformDiscount: discountIdx >= 0 ? money(cols[discountIdx]) : 0,
      sellerDiscount: sellerIdx >= 0 ? money(cols[sellerIdx]) : 0,
      serviceFee: feeIdx >= 0 ? money(cols[feeIdx]) : 0,
      platformIncentive: incentiveIdx >= 0 ? money(cols[incentiveIdx]) : 0,
      subtotal: subtotalIdx >= 0 ? money(cols[subtotalIdx]) : 0,
      shipping: shippingIdx >= 0 ? money(cols[shippingIdx]) : 0,
      platformIncentiveShipping:
        incentiveShipIdx >= 0 ? money(cols[incentiveShipIdx]) : 0,
      productTax: productTaxIdx >= 0 ? money(cols[productTaxIdx]) : 0,
      platformIncentiveTax:
        incentiveTaxIdx >= 0 ? money(cols[incentiveTaxIdx]) : 0,
      shippingTax: shippingTaxIdx >= 0 ? money(cols[shippingTaxIdx]) : 0,
      others: othersIdx >= 0 ? money(cols[othersIdx]) : 0,
      total: money(cols[totalIdx]),
      currency: (currencyIdx >= 0 ? cols[currencyIdx] : "GBP") || "GBP",
    });
  }
  return rows;
}

function add(left: number, right: number): number {
  return roundMoney(left + right);
}

export function aggregateTemuReportsPayments(
  rows: TemuReportsCsvRow[],
): Map<string, TemuReportsPaymentAggregate> {
  const payments = new Map<string, TemuReportsPaymentAggregate>();
  for (const row of rows) {
    if (row.transactionType !== "Order Payment") continue;
    const temuOrderId = splitTemuOrderIds(row.orderId)[0] ?? row.relatedId;
    if (!/^PO-/i.test(temuOrderId)) continue;
    const current = payments.get(temuOrderId) ?? {
      temuOrderId,
      payout: 0,
      paymentRows: 0,
      retail_price: 0,
      platform_discount: 0,
      seller_discount: 0,
      service_fee: 0,
      platform_incentive: 0,
      shipping: 0,
      platform_incentive_shipping: 0,
      product_tax: 0,
      platform_incentive_tax: 0,
      shipping_tax: 0,
      buyer_gross: 0,
      settlement_tax: 0,
    };
    current.paymentRows += 1;
    current.payout = add(current.payout, row.total);
    current.retail_price = add(current.retail_price, row.retailPrice);
    current.platform_discount = add(
      current.platform_discount,
      row.platformDiscount,
    );
    current.seller_discount = add(current.seller_discount, row.sellerDiscount);
    current.service_fee = add(current.service_fee, row.serviceFee);
    current.platform_incentive = add(
      current.platform_incentive,
      row.platformIncentive,
    );
    current.shipping = add(current.shipping, row.shipping);
    current.platform_incentive_shipping = add(
      current.platform_incentive_shipping,
      row.platformIncentiveShipping,
    );
    current.product_tax = add(current.product_tax, row.productTax);
    current.platform_incentive_tax = add(
      current.platform_incentive_tax,
      row.platformIncentiveTax,
    );
    current.shipping_tax = add(current.shipping_tax, row.shippingTax);
    current.buyer_gross = temuGrossFromSettlementColumns(current);
    current.settlement_tax = roundMoney(
      current.product_tax +
        current.platform_incentive_tax +
        current.shipping_tax,
    );
    payments.set(temuOrderId, current);
  }
  return payments;
}

export function aggregateTemuReportsRefunds(
  rows: TemuReportsCsvRow[],
): Map<string, TemuReportsRefundAggregate> {
  const refunds = new Map<string, TemuReportsRefundAggregate>();
  for (const row of rows) {
    if (row.transactionType !== "Refund") continue;
    const temuOrderId = splitTemuOrderIds(row.orderId)[0] ?? row.relatedId;
    if (!/^PO-/i.test(temuOrderId)) continue;
    const current = refunds.get(temuOrderId) ?? {
      temuOrderId,
      payout: 0,
      refundRows: 0,
      quantity: 0,
      retail_price: 0,
      platform_discount: 0,
      seller_discount: 0,
      service_fee: 0,
      platform_incentive: 0,
      shipping: 0,
      platform_incentive_shipping: 0,
      product_tax: 0,
      platform_incentive_tax: 0,
      shipping_tax: 0,
      buyer_gross: 0,
      settlement_tax: 0,
    };
    current.refundRows += 1;
    current.quantity = add(current.quantity, Math.abs(row.quantity));
    current.payout = add(current.payout, row.total);
    current.retail_price = add(current.retail_price, row.retailPrice);
    current.platform_discount = add(
      current.platform_discount,
      row.platformDiscount,
    );
    current.seller_discount = add(current.seller_discount, row.sellerDiscount);
    current.service_fee = add(current.service_fee, row.serviceFee);
    current.platform_incentive = add(
      current.platform_incentive,
      row.platformIncentive,
    );
    current.shipping = add(current.shipping, row.shipping);
    current.platform_incentive_shipping = add(
      current.platform_incentive_shipping,
      row.platformIncentiveShipping,
    );
    current.product_tax = add(current.product_tax, row.productTax);
    current.platform_incentive_tax = add(
      current.platform_incentive_tax,
      row.platformIncentiveTax,
    );
    current.shipping_tax = add(current.shipping_tax, row.shippingTax);
    current.buyer_gross = temuGrossFromSettlementColumns(current);
    current.settlement_tax = roundMoney(
      current.product_tax +
        current.platform_incentive_tax +
        current.shipping_tax,
    );
    refunds.set(temuOrderId, current);
  }
  return refunds;
}

export function isTemuLabelTransaction(transactionType: string): boolean {
  return (
    transactionType === "Shipping label purchase" ||
    transactionType === "Shipping label purchase adjustment"
  );
}
