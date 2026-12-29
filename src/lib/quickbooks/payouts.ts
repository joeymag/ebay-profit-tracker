import {
  BANK_ACCOUNTS,
  CHANNEL_ACCOUNTS,
  type ImportChannel,
} from "@/lib/quickbooks/accounts";
import type { PayoutDraft } from "@/lib/quickbooks/import-types";
import { asMoney } from "@/lib/quickbooks/money";
import { createSupabaseAdmin } from "@/lib/supabase/client";

type PaymentRow = {
  channel: string;
  external_id: string;
  paid_at: string | null;
  txn_type: string | null;
  status: string | null;
  reference: string | null;
  description: string | null;
  amount: number | string | null;
  currency: string;
};

function looksLikePayout(row: PaymentRow): boolean {
  const haystack = `${row.txn_type ?? ""} ${row.description ?? ""} ${row.status ?? ""}`.toLowerCase();
  return /payout|transfer|disbursement|withdraw/.test(haystack);
}

export async function loadStoredPayouts(
  channel: ImportChannel,
): Promise<PaymentRow[]> {
  try {
    const supabase = createSupabaseAdmin();
    const { data, error } = await supabase
      .from("marketplace_payments")
      .select(
        "channel, external_id, paid_at, txn_type, status, reference, description, amount, currency",
      )
      .eq("channel", channel)
      .order("paid_at", { ascending: false })
      .limit(50);
    if (error || !data) return [];
    return (data as PaymentRow[]).filter(looksLikePayout);
  } catch {
    return [];
  }
}

export function matchPayoutToOrders(input: {
  channel: ImportChannel;
  payoutId: string;
  paidAt: string | null;
  amount: number | null;
  currency: string;
  reference: string | null;
  description: string | null;
  orderIds: string[];
  alreadyPosted: boolean;
  bankAccount?: string | null;
}): PayoutDraft {
  const holdReasons: string[] = [];
  const haystack = `${input.reference ?? ""} ${input.description ?? ""}`;
  const matchedOrderIds = input.orderIds.filter((orderId) =>
    haystack.includes(orderId),
  );

  if (input.currency !== "GBP") {
    holdReasons.push(`Payout currency is ${input.currency}, not GBP.`);
  }
  if (input.amount == null) {
    holdReasons.push("Payout amount is missing.");
  }
  if (matchedOrderIds.length === 0) {
    holdReasons.push(
      "Payout could not be matched to marketplace orders, so it was held for review.",
    );
  }

  const bankAccount =
    input.bankAccount &&
    BANK_ACCOUNTS.includes(input.bankAccount as (typeof BANK_ACCOUNTS)[number])
      ? input.bankAccount
      : null;
  if (!bankAccount) {
    holdReasons.push(
      "Bank account for this payout is not confirmed, so it was held for review.",
    );
  }

  const accounts = CHANNEL_ACCOUNTS[input.channel];
  const ready = holdReasons.length === 0 && input.amount != null && bankAccount;
  const lines = ready
    ? [
        {
          postingType: "Debit" as const,
          account: bankAccount,
          amount: Math.abs(input.amount ?? 0),
          description: `Payout ${input.payoutId} to bank`,
        },
        {
          postingType: "Credit" as const,
          account: accounts.clearing,
          amount: Math.abs(input.amount ?? 0),
          description: `Payout ${input.payoutId} from clearing`,
        },
      ]
    : [];

  return {
    channel: input.channel,
    payoutId: input.payoutId,
    paidAt: input.paidAt,
    amount: input.amount,
    currency: input.currency,
    bankAccount,
    matchedOrderIds,
    status: input.alreadyPosted ? "already_posted" : ready ? "ready" : "held",
    holdReasons,
    lines,
  };
}

export async function buildPayoutDrafts(options: {
  channel: ImportChannel;
  orderIds: string[];
  postedPayoutKeys: Set<string>;
}): Promise<PayoutDraft[]> {
  const rows = await loadStoredPayouts(options.channel);
  return rows.map((row) =>
    matchPayoutToOrders({
      channel: options.channel,
      payoutId: row.external_id,
      paidAt: row.paid_at,
      amount: asMoney(row.amount),
      currency: row.currency || "GBP",
      reference: row.reference,
      description: row.description,
      orderIds: options.orderIds,
      alreadyPosted: options.postedPayoutKeys.has(
        `${options.channel}:${row.external_id}`,
      ),
    }),
  );
}
