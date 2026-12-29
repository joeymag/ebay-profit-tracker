import { NextResponse } from "next/server";

import type { ImportChannel } from "@/lib/quickbooks/accounts";
import {
  DEFAULT_EBAY_BATCH_SIZE,
  QUICKBOOKS_IMPORT_POSTING_ALLOWED,
  runQuickbooksImport,
} from "@/lib/quickbooks/import-run";
import {
  isTemuQbPostingEnabled,
  TEMU_QB_POSTING_DISABLED_MESSAGE,
} from "@/lib/quickbooks/temu-posting-switch";

export const maxDuration = 60;

function parseChannel(value: unknown): ImportChannel {
  if (value === "amazon" || value === "temu" || value === "ebay") return value;
  return "ebay";
}

function refuseTemuPosting() {
  return NextResponse.json(
    {
      ok: false,
      error: TEMU_QB_POSTING_DISABLED_MESSAGE,
      postingLocked: true,
      temuQbPostingEnabled: false,
    },
    { status: 403 },
  );
}

function refuseLockedPosting() {
  return NextResponse.json(
    {
      ok: false,
      error:
        "QuickBooks posting is locked. Run a dry run only until the small eBay batch is approved.",
      postingLocked: !QUICKBOOKS_IMPORT_POSTING_ALLOWED,
    },
    { status: 403 },
  );
}

function refuseIfTemuPostRequested(channel: ImportChannel, postingRequested: boolean) {
  if (channel === "temu" && postingRequested && !isTemuQbPostingEnabled()) {
    return refuseTemuPosting();
  }
  return null;
}

export async function POST(request: Request) {
  let body: {
    channel?: string;
    limit?: number;
    dryRun?: boolean;
    confirmPost?: boolean;
  } = {};

  try {
    body = (await request.json()) as typeof body;
  } catch {
    body = {};
  }

  const dryRun = body.dryRun !== false;
  const channel = parseChannel(body.channel);
  const postingRequested = !dryRun || Boolean(body.confirmPost);
  const temuRefusal = refuseIfTemuPostRequested(channel, postingRequested);
  if (temuRefusal) return temuRefusal;

  if (postingRequested) {
    return refuseLockedPosting();
  }

  try {
    const report = await runQuickbooksImport({
      channel,
      limit:
        typeof body.limit === "number" && Number.isFinite(body.limit)
          ? body.limit
          : channel === "temu" || channel === "amazon" || channel === "ebay"
            ? 10000
            : DEFAULT_EBAY_BATCH_SIZE,
      dryRun: true,
      includeUnidentified: channel === "ebay",
      createdFrom: "2026-06-27T00:00:00.000Z",
    });
    return NextResponse.json({
      ...report,
      temuQbPostingEnabled: isTemuQbPostingEnabled(),
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Could not build the QuickBooks dry run.";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const channel = parseChannel(url.searchParams.get("channel"));
  const postingRequested =
    url.searchParams.get("dryRun") === "false" ||
    url.searchParams.get("confirmPost") === "true";
  const limitRaw = Number.parseInt(url.searchParams.get("limit") ?? "", 10);
  const temuRefusal = refuseIfTemuPostRequested(channel, postingRequested);
  if (temuRefusal) return temuRefusal;

  if (postingRequested) {
    return refuseLockedPosting();
  }

  try {
    const report = await runQuickbooksImport({
      channel,
      limit: Number.isFinite(limitRaw)
        ? limitRaw
        : channel === "temu" || channel === "amazon" || channel === "ebay"
          ? 10000
          : DEFAULT_EBAY_BATCH_SIZE,
      dryRun: true,
      includeUnidentified: channel === "ebay",
      createdFrom: "2026-06-27T00:00:00.000Z",
    });
    return NextResponse.json({
      ...report,
      temuQbPostingEnabled: isTemuQbPostingEnabled(),
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Could not build the QuickBooks dry run.";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
