import type { ImportChannel } from "@/lib/quickbooks/accounts";
import type { OrderJournalDraft, PayoutDraft } from "@/lib/quickbooks/import-types";
import {
  assertAmazonQbPostingAllowed,
  assertEbayQbPostingAllowed,
  assertTemuQbPostingAllowed,
} from "@/lib/quickbooks/posting-switches";
import { createSupabaseAdmin } from "@/lib/supabase/client";
import { hasSupabaseServiceRoleKey } from "@/lib/supabase/config";

export type PostedOrderKey = {
  channel: ImportChannel;
  marketplaceOrderId: string;
  entryKind: "sale" | "reversal";
};

function keyOf(channel: string, marketplaceOrderId: string, entryKind: string) {
  return `${channel}:${marketplaceOrderId}:${entryKind}`;
}

export async function loadPostedOrderKeys(): Promise<Set<string>> {
  const keys = new Set<string>();
  try {
    const supabase = createSupabaseAdmin();
    const pageSize = 1000;
    for (let from = 0; from < 20000; from += pageSize) {
      const { data, error } = await supabase
        .from("quickbooks_posted_orders")
        .select("channel, marketplace_order_id, entry_kind")
        .range(from, from + pageSize - 1);
      if (error || !data) return keys;
      for (const row of data as Array<{
        channel: string;
        marketplace_order_id: string;
        entry_kind: string;
      }>) {
        keys.add(keyOf(row.channel, row.marketplace_order_id, row.entry_kind));
      }
      if (data.length < pageSize) break;
    }
  } catch {
    return keys;
  }
  return keys;
}

export async function loadPostedPayoutKeys(): Promise<Set<string>> {
  const keys = new Set<string>();
  try {
    const supabase = createSupabaseAdmin();
    const pageSize = 1000;
    for (let from = 0; from < 20000; from += pageSize) {
      const { data, error } = await supabase
        .from("quickbooks_posted_payouts")
        .select("channel, payout_id")
        .range(from, from + pageSize - 1);
      if (error || !data) return keys;
      for (const row of data as Array<{ channel: string; payout_id: string }>) {
        keys.add(`${row.channel}:${row.payout_id}`);
      }
      if (data.length < pageSize) break;
    }
  } catch {
    return keys;
  }
  return keys;
}

export async function isPostedOrder(input: {
  channel: ImportChannel;
  marketplaceOrderId: string;
  entryKind: "sale" | "reversal";
  docNumber?: string;
}): Promise<boolean> {
  try {
    const supabase = createSupabaseAdmin();
    const { data, error } = await supabase
      .from("quickbooks_posted_orders")
      .select("marketplace_order_id")
      .eq("channel", input.channel)
      .eq("marketplace_order_id", input.marketplaceOrderId)
      .eq("entry_kind", input.entryKind)
      .maybeSingle();
    if (!error && data) return true;
    if (input.docNumber) {
      const byDoc = await supabase
        .from("quickbooks_posted_orders")
        .select("qb_doc_number")
        .eq("qb_doc_number", input.docNumber)
        .maybeSingle();
      if (!byDoc.error && byDoc.data) return true;
    }
  } catch {
    return false;
  }
  return false;
}

export async function isPostedPayout(input: {
  channel: ImportChannel;
  payoutId: string;
}): Promise<boolean> {
  try {
    const supabase = createSupabaseAdmin();
    const { data, error } = await supabase
      .from("quickbooks_posted_payouts")
      .select("payout_id")
      .eq("channel", input.channel)
      .eq("payout_id", input.payoutId)
      .maybeSingle();
    return !error && Boolean(data);
  } catch {
    return false;
  }
}

export function postedOrderKey(
  channel: ImportChannel,
  marketplaceOrderId: string,
  entryKind: "sale" | "reversal",
): string {
  return keyOf(channel, marketplaceOrderId, entryKind);
}

export async function recordPostedOrder(
  draft: OrderJournalDraft,
  qbTxnId: string,
): Promise<void> {
  if (draft.channel === "temu") {
    assertTemuQbPostingAllowed("recordPostedOrder");
  }
  if (draft.channel === "ebay") {
    assertEbayQbPostingAllowed("recordPostedOrder");
  }
  if (draft.channel === "amazon") {
    assertAmazonQbPostingAllowed("recordPostedOrder");
  }
  if (!hasSupabaseServiceRoleKey()) {
    throw new Error(
      "SUPABASE_SERVICE_ROLE_KEY is required to record posted QuickBooks orders.",
    );
  }

  const supabase = createSupabaseAdmin();
  const { error } = await supabase.from("quickbooks_posted_orders").upsert(
    {
      channel: draft.channel,
      marketplace_order_id: draft.marketplaceOrderId,
      entry_kind: draft.entryKind,
      shopify_id: draft.shopifyId,
      order_number: draft.orderNumber,
      qb_txn_id: qbTxnId,
      qb_doc_number: draft.docNumber,
      gross_sale: draft.grossSale,
      tax:
        draft.channel === "ebay" ||
        draft.channel === "amazon" ||
        draft.channel === "temu"
          ? draft.vatAmount
          : draft.tax,
      shipping_charged: draft.shippingCharged,
      fees: draft.fees,
      ads_fee: draft.adsFee,
      postage: draft.postage,
      clearing_amount: draft.clearingAmount ?? 0,
      currency: draft.currency,
      posted_at: new Date().toISOString(),
    },
    { onConflict: "channel,marketplace_order_id,entry_kind" },
  );
  if (error) throw new Error(error.message);
}

export async function recordPostedPayout(
  draft: PayoutDraft,
  qbTxnId: string,
): Promise<void> {
  if (draft.channel === "temu") {
    assertTemuQbPostingAllowed("recordPostedPayout");
  }
  if (draft.channel === "ebay") {
    assertEbayQbPostingAllowed("recordPostedPayout");
  }
  if (draft.channel === "amazon") {
    assertAmazonQbPostingAllowed("recordPostedPayout");
  }
  if (!hasSupabaseServiceRoleKey()) {
    throw new Error(
      "SUPABASE_SERVICE_ROLE_KEY is required to record posted QuickBooks payouts.",
    );
  }
  if (draft.amount == null) {
    throw new Error(`Payout ${draft.payoutId} has no amount.`);
  }

  const supabase = createSupabaseAdmin();
  const { error } = await supabase.from("quickbooks_posted_payouts").upsert(
    {
      channel: draft.channel,
      payout_id: draft.payoutId,
      qb_txn_id: qbTxnId,
      amount: draft.amount,
      currency: draft.currency,
      bank_account: draft.bankAccount,
      posted_at: new Date().toISOString(),
    },
    { onConflict: "channel,payout_id" },
  );
  if (error) throw new Error(error.message);
}
