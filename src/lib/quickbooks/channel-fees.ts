import { amazonFetch } from "@/lib/amazon/client";
import { getAmazonConfig } from "@/lib/amazon/config";
import {
  dedupeFinanceTransactions,
  extractAmazonFeeLinesForTest,
} from "@/lib/amazon/monthly-fees";
import { roundMoney } from "@/lib/quickbooks/money";
import { getStoredAmazonRefreshToken } from "@/lib/amazon/token-store";

type TransactionsResponse = {
  nextToken?: string;
  transactions?: unknown[];
  payload?: {
    nextToken?: string;
    transactions?: unknown[];
  };
};

export async function fetchAmazonOrderFees(
  amazonOrderId: string,
): Promise<{ fees: number; adsFee: number } | null> {
  if (!(await getStoredAmazonRefreshToken())) {
    return null;
  }

  const { marketplaceId } = getAmazonConfig();
  const collected: unknown[] = [];
  let nextToken: string | undefined;

  for (let page = 0; page < 5; page += 1) {
    const data = await amazonFetch<TransactionsResponse>({
      path: "/finances/2024-06-19/transactions",
      query: {
        marketplaceId,
        relatedIdentifierName: "ORDER_ID",
        relatedIdentifierValue: amazonOrderId,
        nextToken,
      },
    });
    collected.push(...(data.payload?.transactions ?? data.transactions ?? []));
    nextToken = data.payload?.nextToken ?? data.nextToken;
    if (!nextToken) break;
  }

  if (collected.length === 0) return null;

  let fees = 0;
  let adsFee = 0;
  let sawFee = false;
  for (const transaction of dedupeFinanceTransactions(
    collected as Parameters<typeof dedupeFinanceTransactions>[0],
  )) {
    // Order profit keeps the sale fee. Refund reversals are handled by refund_amount.
    if (
      String(
        (transaction as { transactionType?: string }).transactionType ?? "",
      ).trim() === "Refund"
    ) {
      continue;
    }
    const lines = extractAmazonFeeLinesForTest(
      transaction as Parameters<typeof extractAmazonFeeLinesForTest>[0],
    );
    for (const line of lines) {
      sawFee = true;
      fees += line.amount;
      if (line.category === "Advertising") adsFee += line.amount;
    }
  }

  if (!sawFee) return null;
  return { fees: roundMoney(fees), adsFee: roundMoney(adsFee) };
}

export async function fetchTemuOrderFees(): Promise<{
  fees: number;
  adsFee: number;
} | null> {
  // Temu order amounts in this project expose estimated settlement, not a
  // confirmed per-order fee. Do not invent a fee from the settlement gap.
  return null;
}
