import { NextResponse } from "next/server";

import { runAutoPipeline } from "@/lib/pipeline/auto-pipeline";

export const maxDuration = 300;

export async function POST() {
  try {
    const result = await runAutoPipeline({ trigger: "manual" });
    return NextResponse.json(result);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Could not run the pipeline.";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
