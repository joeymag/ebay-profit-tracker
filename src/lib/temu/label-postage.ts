import { roundMoney } from "@/lib/quickbooks/money";
import {
  isTemuLabelTransaction,
  splitTemuOrderIds,
  type TemuReportsCsvRow,
} from "@/lib/temu/settlement-report-csv";

export type TemuLabelPostage = {
  temuOrderId: string;
  signedTotal: number;
  postageGross: number;
  hasLabelRefund: boolean;
  rowCount: number;
};

export type TemuLinkedLabelRow = {
  relatedId: string;
  orderIds: string[];
  transactionType: string;
  txnDate: string;
  signedTotal: number;
  allocated: Array<{ temuOrderId: string; signedTotal: number }>;
};

export function allocateSignedTotal(
  signedTotal: number,
  orderIds: string[],
): Array<{ temuOrderId: string; signedTotal: number }> {
  if (orderIds.length === 0) return [];
  if (orderIds.length === 1) {
    return [{ temuOrderId: orderIds[0]!, signedTotal: roundMoney(signedTotal) }];
  }
  const pence = Math.round(signedTotal * 100);
  const base = Math.trunc(pence / orderIds.length);
  let remainder = pence - base * orderIds.length;
  return orderIds.map((temuOrderId) => {
    const extra = remainder === 0 ? 0 : remainder > 0 ? 1 : -1;
    remainder -= extra;
    return {
      temuOrderId,
      signedTotal: roundMoney((base + extra) / 100),
    };
  });
}

export function linkTemuReportLabels(
  rows: TemuReportsCsvRow[],
): TemuLinkedLabelRow[] {
  return rows.filter((row) => isTemuLabelTransaction(row.transactionType)).map((row) => {
    const orderIds = splitTemuOrderIds(row.orderId);
    return {
      relatedId: row.relatedId,
      orderIds,
      transactionType: row.transactionType,
      txnDate: row.txnDate,
      signedTotal: row.total,
      allocated: allocateSignedTotal(row.total, orderIds),
    };
  });
}

export function postageByOrderFromReportLabels(
  rows: TemuReportsCsvRow[],
): Map<string, TemuLabelPostage> {
  const postage = new Map<string, TemuLabelPostage>();
  for (const linked of linkTemuReportLabels(rows)) {
    for (const part of linked.allocated) {
      const current = postage.get(part.temuOrderId) ?? {
        temuOrderId: part.temuOrderId,
        signedTotal: 0,
        postageGross: 0,
        hasLabelRefund: false,
        rowCount: 0,
      };
      current.signedTotal = roundMoney(current.signedTotal + part.signedTotal);
      current.postageGross = roundMoney(-current.signedTotal);
      current.hasLabelRefund = current.hasLabelRefund || part.signedTotal > 0;
      current.rowCount += 1;
      postage.set(part.temuOrderId, current);
    }
  }
  return postage;
}

export function postageGrossFromSignedLabelTotals(
  signedTotals: number[],
): { postageGross: number; hasLabelRefund: boolean } {
  const signedTotal = signedTotals.reduce(
    (sum, value) => roundMoney(sum + value),
    0,
  );
  return {
    postageGross: roundMoney(-signedTotal),
    hasLabelRefund: signedTotals.some((value) => value > 0),
  };
}
