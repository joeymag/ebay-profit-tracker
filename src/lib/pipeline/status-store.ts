import { createSupabaseAdmin } from "@/lib/supabase/client";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import type { Json } from "@/lib/supabase/database.types";

export type PipelineRunRow = {
  id: string;
  started_at: string;
  completed_at: string | null;
  trigger: string;
  dry_run: boolean;
  status: string;
  posting_switches: Json;
  imported: Json;
  held: Json;
  would_post: Json;
  settlement_api: Json;
  error: string | null;
};

export async function startPipelineRun(input: {
  trigger: string;
  dryRun: boolean;
  postingSwitches: Json;
}): Promise<string | null> {
  if (!isSupabaseConfigured()) return null;
  try {
    const supabase = createSupabaseAdmin();
    const { data, error } = await supabase
      .from("pipeline_runs")
      .insert({
        trigger: input.trigger,
        dry_run: input.dryRun,
        status: "running",
        posting_switches: input.postingSwitches,
      })
      .select("id")
      .single();
    if (error || !data) return null;
    return data.id;
  } catch {
    return null;
  }
}

export async function finishPipelineRun(
  id: string | null,
  input: {
    status: string;
    imported: Json;
    held: Json;
    wouldPost: Json;
    settlementApi: Json;
    error?: string | null;
  },
): Promise<void> {
  if (!id || !isSupabaseConfigured()) return;
  try {
    const supabase = createSupabaseAdmin();
    await supabase
      .from("pipeline_runs")
      .update({
        completed_at: new Date().toISOString(),
        status: input.status,
        imported: input.imported,
        held: input.held,
        would_post: input.wouldPost,
        settlement_api: input.settlementApi,
        error: input.error ?? null,
      })
      .eq("id", id);
  } catch {
    // Status logging must not fail the pipeline.
  }
}

export async function loadLatestPipelineRun(): Promise<PipelineRunRow | null> {
  if (!isSupabaseConfigured()) return null;
  try {
    const supabase = createSupabaseAdmin();
    const { data, error } = await supabase
      .from("pipeline_runs")
      .select(
        "id, started_at, completed_at, trigger, dry_run, status, posting_switches, imported, held, would_post, settlement_api, error",
      )
      .order("started_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error || !data) return null;
    return data as PipelineRunRow;
  } catch {
    return null;
  }
}
