import { NextResponse } from "next/server";

import { loadRecentPipelineFailures } from "@/lib/pipeline/failure-store";
import { loadLatestPipelineRun } from "@/lib/pipeline/status-store";
import { postingSwitchSnapshot } from "@/lib/quickbooks/posting-switches";

export async function GET() {
  const latest = await loadLatestPipelineRun();
  const failures = await loadRecentPipelineFailures();
  return NextResponse.json({
    ok: true,
    postingSwitches: postingSwitchSnapshot(),
    latest,
    failures,
  });
}
