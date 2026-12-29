"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatMoney } from "@/lib/format";
import type {
  ImportDryRunReport,
  OrderJournalDraft,
} from "@/lib/quickbooks/import-types";

function OrderTable({
  orders,
  empty,
}: {
  orders: OrderJournalDraft[];
  empty: string;
}) {
  if (orders.length === 0) {
    return <p className="text-sm text-muted-foreground">{empty}</p>;
  }

  return (
    <div className="overflow-x-auto">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Order</TableHead>
            <TableHead>Marketplace id</TableHead>
            <TableHead className="text-right">Gross sale</TableHead>
            <TableHead className="text-right">Net sale</TableHead>
            <TableHead className="text-right">VAT</TableHead>
            <TableHead className="text-right">Fees</TableHead>
            <TableHead className="text-right">Net fees</TableHead>
            <TableHead className="text-right">Fee VAT</TableHead>
            <TableHead className="text-right">Postage</TableHead>
            <TableHead className="text-right">Clearing</TableHead>
            <TableHead>Accounts</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {orders.map((order) => (
            <TableRow key={`${order.marketplaceOrderId}-${order.entryKind}`}>
              <TableCell>{order.orderNumber}</TableCell>
              <TableCell className="font-mono text-xs">
                {order.marketplaceOrderId}
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {formatMoney(order.grossSale)}
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {formatMoney(order.netSale)}
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {formatMoney(order.vatAmount)}
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {order.fees == null ? "Held" : formatMoney(order.fees)}
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {order.netFees == null ? "Held" : formatMoney(order.netFees)}
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {order.feeVatAmount == null
                  ? "Held"
                  : formatMoney(order.feeVatAmount)}
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {order.postage == null ? "Held" : formatMoney(order.postage)}
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {order.clearingAmount == null
                  ? "Held"
                  : formatMoney(order.clearingAmount)}
              </TableCell>
              <TableCell className="text-xs text-muted-foreground">
                {order.salesAccount}, {order.feesAccount}
                {order.advertisingAccount ? `, ${order.advertisingAccount}` : ""}
                , {order.postageAccount}, {order.clearingAccount}
                {order.vatAccount ? `, ${order.vatAccount}` : ""}
                {order.vatCode ? ` (${order.vatCode})` : ""}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

export function QuickbooksImportCard() {
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<ImportDryRunReport | null>(null);

  async function runDryRun(channel: "ebay" | "temu") {
    setRunning(true);
    setError(null);
    try {
      const response = await fetch("/api/quickbooks/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          channel,
          limit: channel === "temu" ? 10000 : 5,
          dryRun: true,
        }),
      });
      const payload = (await response.json()) as ImportDryRunReport & {
        error?: string;
      };
      if (!response.ok || !payload.ok) {
        setError(payload.error ?? "Could not build the dry run.");
        return;
      }
      setReport(payload);
    } catch {
      setError("Could not build the dry run.");
    } finally {
      setRunning(false);
    }
  }

  return (
    <Card className="surface-card">
      <CardHeader>
        <CardTitle>Per-order QuickBooks import</CardTitle>
        <CardDescription>
          Each order price and seller fee are treated as VAT-inclusive.
          The net sale is recorded in the channel sales account, the net fee is
          recorded in the channel fees account, and output VAT and input VAT go
          to VAT Control with 20.0% S. The full price stays in clearing until
          the full VAT-inclusive fees and postage are deducted. Payouts are not
          income. This screen currently runs a dry run only. Temu posting stays
          off unless TEMU_QB_POSTING_ENABLED is true.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="secondary">Dry run</Badge>
          <Badge variant="outline">Posting locked</Badge>
          <Badge variant="outline">Temu posting off</Badge>
          <Button
            type="button"
            onClick={() => void runDryRun("ebay")}
            disabled={running}
          >
            {running ? (
              <>
                <Loader2 className="size-4 animate-spin" />
                Building dry run…
              </>
            ) : (
              "Dry run 5 eBay orders"
            )}
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => void runDryRun("temu")}
            disabled={running}
          >
            Dry run Temu orders
          </Button>
        </div>

        {error ? <p className="text-sm text-destructive">{error}</p> : null}

        {report ? (
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              {report.quickbooksConnected
                ? `Connected${report.companyName ? ` to ${report.companyName}` : ""}.`
                : "QuickBooks is not connected. The dry run still lists the entries that would be created."}{" "}
              {report.vatNote}
            </p>
            <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
              <div>
                <p className="text-xs text-muted-foreground">Gross sale</p>
                <p className="text-lg tabular-nums">
                  {formatMoney(report.totals.grossSale)}
                </p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">Net sale</p>
                <p className="text-lg tabular-nums">
                  {formatMoney(report.totals.netSale)}
                </p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">VAT</p>
                <p className="text-lg tabular-nums">
                  {formatMoney(report.totals.vatAmount)}
                </p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">Fees</p>
                <p className="text-lg tabular-nums">
                  {formatMoney(report.totals.fees)}
                </p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">Postage</p>
                <p className="text-lg tabular-nums">
                  {formatMoney(report.totals.postage)}
                </p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">Clearing</p>
                <p className="text-lg tabular-nums">
                  {formatMoney(report.totals.clearingAmount)}
                </p>
              </div>
            </div>

            <div className="space-y-2">
              <h3 className="text-sm font-medium">Ready to post later</h3>
              <OrderTable
                orders={report.orders}
                empty="No orders in this batch are ready."
              />
            </div>

            <div className="space-y-2">
              <h3 className="text-sm font-medium">Already posted</h3>
              {report.alreadyPosted.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  No orders in this scan are already posted.
                </p>
              ) : (
                <ul className="space-y-2 text-sm">
                  {report.alreadyPosted.map((order) => (
                    <li key={`posted-${order.marketplaceOrderId}`}>
                      {order.orderNumber} ({order.marketplaceOrderId}) is already
                      posted and was left as it is.
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="space-y-2">
              <h3 className="text-sm font-medium">Held orders</h3>
              {report.heldOrders.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  No held orders in this batch or the recent scan.
                </p>
              ) : (
                <ul className="space-y-2 text-sm">
                  {report.heldOrders.map((order) => (
                    <li key={`held-${order.marketplaceOrderId}`}>
                      {order.orderNumber} ({order.marketplaceOrderId}):{" "}
                      {order.holdReasons.join(" ")}
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <p className="text-sm text-muted-foreground">
              {report.unidentifiedCount} orders have no eBay, Amazon, or Temu
              order id and were left out of the import.
            </p>
            <p className="text-sm text-muted-foreground">
              {report.heldPayouts.length} payout
              {report.heldPayouts.length === 1 ? "" : "s"} held for review.
              Unmatched payouts are not guessed.
            </p>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
