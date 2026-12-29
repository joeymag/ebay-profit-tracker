"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2, RefreshCw } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

type SwitchSnapshot = {
  temu: boolean;
  ebay: boolean;
  amazon: boolean;
  monthlySubscriptions: boolean;
};

type LatestRun = {
  started_at: string;
  completed_at: string | null;
  trigger: string;
  dry_run: boolean;
  status: string;
  imported?: { created?: number; temuCreated?: number };
  held?: { temu?: unknown[]; ebay?: unknown[]; amazon?: unknown[] };
  would_post?: { temu?: unknown[]; ebay?: unknown[]; amazon?: unknown[] };
  error?: string | null;
};

type FailureRow = {
  id: number;
  channel: string;
  order_number: string | null;
  marketplace_order_id: string | null;
  error: string;
  uk_time: string;
};

type StatusPayload = {
  ok: boolean;
  postingSwitches: SwitchSnapshot;
  latest: LatestRun | null;
  failures?: FailureRow[];
  error?: string;
};

function countOf(value: unknown): number {
  return Array.isArray(value) ? value.length : 0;
}

export function PipelineStatusCard() {
  const [status, setStatus] = useState<StatusPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const loadStatus = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch("/api/pipeline/status");
      const payload = (await response.json()) as StatusPayload;
      if (!payload.ok) {
        setError(payload.error ?? "Could not load pipeline status.");
        return;
      }
      setStatus(payload);
    } catch {
      setError("Could not load pipeline status.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  async function syncNow() {
    setRunning(true);
    setError(null);
    setMessage(null);
    try {
      const response = await fetch("/api/pipeline/sync", { method: "POST" });
      const payload = (await response.json()) as {
        ok?: boolean;
        error?: string;
        imported?: { created?: number };
        dryRun?: boolean;
        quickbooksWrites?: number;
        temu?: { readyOrders?: number; heldOrders?: number; postedOrders?: number };
      };
      if (!response.ok || !payload.ok) {
        setError(payload.error ?? "Pipeline sync failed.");
        return;
      }
      setMessage(
        payload.dryRun === false
          ? `Pipeline finished. Imported ${payload.imported?.created ?? 0}. Temu posted ${payload.temu?.postedOrders ?? 0} and held ${payload.temu?.heldOrders ?? 0}. QuickBooks writes: ${payload.quickbooksWrites ?? 0}.`
          : `Dry run finished. Imported ${payload.imported?.created ?? 0}. Temu would post ${payload.temu?.readyOrders ?? 0} and hold ${payload.temu?.heldOrders ?? 0}. QuickBooks was not written.`,
      );
      await loadStatus();
    } catch {
      setError("Pipeline sync failed.");
    } finally {
      setRunning(false);
    }
  }

  const switches = status?.postingSwitches;
  const latest = status?.latest;

  return (
    <Card className="surface-card">
      <CardHeader>
        <CardTitle>Order sync and QuickBooks pipeline</CardTitle>
        <CardDescription>
          New marketplace orders are imported automatically. Settled Temu orders
          are dry-run against QuickBooks until posting is turned on. Unsettled
          orders stay held. This screen never writes to QuickBooks while the
          posting switches are off.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="secondary">
            {latest?.dry_run === false ? "Posting run" : "Dry run"}
          </Badge>
          <Badge variant={switches?.temu ? "default" : "outline"}>
            Temu posting {switches?.temu ? "on" : "off"}
          </Badge>
          <Badge variant={switches?.ebay ? "default" : "outline"}>
            eBay posting {switches?.ebay ? "on" : "off"}
          </Badge>
          <Badge variant={switches?.amazon ? "default" : "outline"}>
            Amazon posting {switches?.amazon ? "on" : "off"}
          </Badge>
          <Badge variant={switches?.monthlySubscriptions ? "default" : "outline"}>
            Subscriptions {switches?.monthlySubscriptions ? "on" : "off"}
          </Badge>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="button" onClick={() => void syncNow()} disabled={running}>
            {running ? (
              <>
                <Loader2 className="size-4 animate-spin" />
                Syncing…
              </>
            ) : (
              "Sync now"
            )}
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => void loadStatus()}
            disabled={loading}
          >
            {loading ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />}
            Refresh status
          </Button>
        </div>
        {message ? <p className="text-sm text-muted-foreground">{message}</p> : null}
        {error ? <p className="text-sm text-destructive">{error}</p> : null}
        {latest ? (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 text-sm">
            <div>
              <p className="text-muted-foreground">Last sync</p>
              <p>{new Date(latest.started_at).toLocaleString("en-GB")}</p>
            </div>
            <div>
              <p className="text-muted-foreground">Imported</p>
              <p>{latest.imported?.created ?? 0}</p>
            </div>
            <div>
              <p className="text-muted-foreground">Held</p>
              <p>
                Temu {countOf(latest.held?.temu)}, eBay {countOf(latest.held?.ebay)},
                Amazon {countOf(latest.held?.amazon)}
              </p>
            </div>
            <div>
              <p className="text-muted-foreground">
                {latest.dry_run === false ? "Posted" : "Would post"}
              </p>
              <p>
                Temu {countOf(latest.would_post?.temu)}, eBay{" "}
                {countOf(latest.would_post?.ebay)}, Amazon{" "}
                {countOf(latest.would_post?.amazon)}
              </p>
            </div>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            {loading ? "Loading last sync…" : "No pipeline run has been recorded yet."}
          </p>
        )}
        {latest?.error ? (
          <p className="text-sm text-destructive">{latest.error}</p>
        ) : null}
        {status?.failures && status.failures.length > 0 ? (
          <div className="space-y-2">
            <p className="text-sm font-medium">QuickBooks post failures</p>
            <ul className="space-y-1 text-sm text-muted-foreground">
              {status.failures.map((failure) => (
                <li key={failure.id}>
                  {failure.channel} {failure.order_number ?? "unknown order"} (
                  {failure.marketplace_order_id ?? "no marketplace id"}):{" "}
                  {failure.error} · {failure.uk_time}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
