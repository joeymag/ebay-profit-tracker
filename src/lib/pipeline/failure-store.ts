import { createSupabaseAdmin } from "@/lib/supabase/client";
import { isSupabaseConfigured } from "@/lib/supabase/config";

export type PipelineFailureRow = {
  id: number;
  created_at: string;
  channel: string;
  order_number: string | null;
  marketplace_order_id: string | null;
  doc_number: string | null;
  error: string;
  attempts: number;
  notified: boolean;
  uk_time: string;
};

export async function recordPipelineFailure(input: {
  channel: string;
  orderNumber: string | null;
  marketplaceOrderId: string | null;
  docNumber: string | null;
  error: string;
  attempts: number;
  ukTime: string;
  notified: boolean;
}): Promise<boolean> {
  if (!isSupabaseConfigured()) return false;
  try {
    const supabase = createSupabaseAdmin();
    const { error } = await supabase.from("pipeline_failures").insert({
      channel: input.channel,
      order_number: input.orderNumber,
      marketplace_order_id: input.marketplaceOrderId,
      doc_number: input.docNumber,
      error: input.error,
      attempts: input.attempts,
      notified: input.notified,
      uk_time: input.ukTime,
    });
    return !error;
  } catch {
    return false;
  }
}

export async function loadRecentPipelineFailures(
  limit = 20,
): Promise<PipelineFailureRow[]> {
  if (!isSupabaseConfigured()) return [];
  try {
    const supabase = createSupabaseAdmin();
    const { data, error } = await supabase
      .from("pipeline_failures")
      .select(
        "id, created_at, channel, order_number, marketplace_order_id, doc_number, error, attempts, notified, uk_time",
      )
      .order("created_at", { ascending: false })
      .limit(limit);
    if (error || !data) return [];
    return data as PipelineFailureRow[];
  } catch {
    return [];
  }
}
