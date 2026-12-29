"use client";

import { useMemo, useState } from "react";
import { FileDown, Plus, Printer, Trash2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { createManualInvoiceNumber } from "@/lib/orders/invoice-number";

type LineDraft = {
  id: string;
  title: string;
  sku: string;
  quantity: string;
  unitPrice: string;
};

function newLine(): LineDraft {
  return {
    id: crypto.randomUUID(),
    title: "",
    sku: "",
    quantity: "1",
    unitPrice: "",
  };
}

function parseMoney(value: string): number {
  const n = Number.parseFloat(value.replace(/£/g, "").replace(/,/g, "").trim());
  return Number.isFinite(n) ? n : 0;
}

function parseQty(value: string): number {
  const n = Number.parseFloat(value.trim());
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function formatGbp(amount: number): string {
  return new Intl.NumberFormat("en-GB", {
    style: "currency",
    currency: "GBP",
  }).format(amount);
}

function todayInputValue(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function CreateInvoicePanel() {
  const [invoiceNumber, setInvoiceNumber] = useState(() =>
    createManualInvoiceNumber(),
  );
  const [invoiceDate, setInvoiceDate] = useState(todayInputValue);
  const [customerName, setCustomerName] = useState("");
  const [customerAddress, setCustomerAddress] = useState("");
  const [shipping, setShipping] = useState("");
  const [tax, setTax] = useState("");
  const [notes, setNotes] = useState("");
  const [lines, setLines] = useState<LineDraft[]>(() => [newLine()]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const totals = useMemo(() => {
    const subtotal = lines.reduce((sum, line) => {
      return sum + parseQty(line.quantity) * parseMoney(line.unitPrice);
    }, 0);
    const shippingAmount = parseMoney(shipping);
    const taxAmount = parseMoney(tax);
    return {
      subtotal,
      shipping: shippingAmount,
      tax: taxAmount,
      total: subtotal + shippingAmount + taxAmount,
    };
  }, [lines, shipping, tax]);

  function updateLine(id: string, patch: Partial<LineDraft>) {
    setLines((current) =>
      current.map((line) => (line.id === id ? { ...line, ...patch } : line)),
    );
  }

  function removeLine(id: string) {
    setLines((current) =>
      current.length <= 1 ? current : current.filter((line) => line.id !== id),
    );
  }

  async function generatePdf(mode: "download" | "print") {
    setLoading(true);
    setError(null);

    try {
      const response = await fetch("/api/invoices/custom", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          invoiceNumber: invoiceNumber.trim(),
          invoiceDate,
          customerName,
          customerAddress,
          shipping,
          tax,
          notes,
          currency: "GBP",
          lineItems: lines.map((line) => ({
            title: line.title,
            sku: line.sku,
            quantity: line.quantity,
            unitPrice: line.unitPrice,
          })),
        }),
      });

      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as {
          error?: string;
        } | null;
        throw new Error(payload?.error || "Could not create the invoice.");
      }

      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const safeName = (invoiceNumber || "invoice").replace(/[^\w.-]+/g, "_");

      if (mode === "print") {
        const printWindow = window.open(url, "_blank", "noopener,noreferrer");
        if (!printWindow) {
          throw new Error(
            "Pop-up blocked — allow pop-ups, or use Download PDF instead.",
          );
        }
        // Revoke after the tab has had time to load the blob.
        window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      } else {
        const link = document.createElement("a");
        link.href = url;
        link.download = `invoice-${safeName}.pdf`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        URL.revokeObjectURL(url);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create invoice.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_18rem]">
      <Card className="surface-card">
        <CardHeader>
          <CardTitle>Create an A4 invoice</CardTitle>
          <CardDescription>
            Enter the customer and product lines, then download or open the PDF
            to print on A4. Same tstrade branding as order invoices.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label htmlFor="invoice-number" className="text-sm font-medium">
                Invoice number
              </label>
              <Input
                id="invoice-number"
                value={invoiceNumber}
                onChange={(event) => setInvoiceNumber(event.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="invoice-date" className="text-sm font-medium">
                Invoice date
              </label>
              <Input
                id="invoice-date"
                type="date"
                value={invoiceDate}
                onChange={(event) => setInvoiceDate(event.target.value)}
              />
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label htmlFor="customer-name" className="text-sm font-medium">
                Customer name
              </label>
              <Input
                id="customer-name"
                value={customerName}
                onChange={(event) => setCustomerName(event.target.value)}
                placeholder="Company or person"
              />
            </div>
            <div className="space-y-1.5 sm:col-span-2">
              <label htmlFor="customer-address" className="text-sm font-medium">
                Customer address
              </label>
              <textarea
                id="customer-address"
                value={customerAddress}
                onChange={(event) => setCustomerAddress(event.target.value)}
                rows={3}
                placeholder={"Address line 1\nTown\nPostcode"}
                className="border-input bg-background placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-ring/50 flex min-h-[5.5rem] w-full rounded-lg border px-3 py-2 text-sm shadow-xs outline-none focus-visible:ring-[3px]"
              />
            </div>
          </div>

          <div className="space-y-3">
            <div className="flex items-center justify-between gap-3">
              <h3 className="text-sm font-semibold">Products</h3>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setLines((current) => [...current, newLine()])}
              >
                <Plus className="size-4" />
                Add line
              </Button>
            </div>

            <div className="space-y-3">
              {lines.map((line, index) => (
                <div
                  key={line.id}
                  className="grid gap-2 rounded-lg border border-border/70 p-3 sm:grid-cols-[minmax(0,1.4fr)_minmax(0,0.7fr)_5rem_6.5rem_auto]"
                >
                  <div className="space-y-1">
                    <label className="text-xs text-muted-foreground">
                      Product name {index + 1}
                    </label>
                    <Input
                      value={line.title}
                      onChange={(event) =>
                        updateLine(line.id, { title: event.target.value })
                      }
                      placeholder="e.g. M8 Nyloc Nuts · Pack of 50"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs text-muted-foreground">
                      SKU (optional)
                    </label>
                    <Input
                      value={line.sku}
                      onChange={(event) =>
                        updateLine(line.id, { sku: event.target.value })
                      }
                      placeholder="SKU"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs text-muted-foreground">Qty</label>
                    <Input
                      inputMode="decimal"
                      value={line.quantity}
                      onChange={(event) =>
                        updateLine(line.id, { quantity: event.target.value })
                      }
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs text-muted-foreground">
                      Unit price (£)
                    </label>
                    <Input
                      inputMode="decimal"
                      value={line.unitPrice}
                      onChange={(event) =>
                        updateLine(line.id, { unitPrice: event.target.value })
                      }
                      placeholder="0.00"
                    />
                  </div>
                  <div className="flex items-end justify-end">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="text-muted-foreground"
                      disabled={lines.length <= 1}
                      onClick={() => removeLine(line.id)}
                      aria-label="Remove line"
                    >
                      <Trash2 className="size-4" />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label htmlFor="shipping" className="text-sm font-medium">
                Shipping (£) — optional
              </label>
              <Input
                id="shipping"
                inputMode="decimal"
                value={shipping}
                onChange={(event) => setShipping(event.target.value)}
                placeholder="0.00"
              />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="tax" className="text-sm font-medium">
                Tax / VAT (£) — optional
              </label>
              <Input
                id="tax"
                inputMode="decimal"
                value={tax}
                onChange={(event) => setTax(event.target.value)}
                placeholder="0.00"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="invoice-notes" className="text-sm font-medium">
              Footer note — optional
            </label>
            <textarea
              id="invoice-notes"
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
              rows={2}
              placeholder="Payment terms, delivery notes, etc."
              className="border-input bg-background placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-ring/50 flex min-h-[4rem] w-full rounded-lg border px-3 py-2 text-sm shadow-xs outline-none focus-visible:ring-[3px]"
            />
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <Button
              type="button"
              disabled={loading}
              onClick={() => void generatePdf("print")}
            >
              <Printer className="size-4" />
              {loading ? "Preparing…" : "Open PDF to print"}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={loading}
              onClick={() => void generatePdf("download")}
            >
              <FileDown className="size-4" />
              Download PDF
            </Button>
            {error ? (
              <p className="text-sm text-destructive">{error}</p>
            ) : null}
          </div>
        </CardContent>
      </Card>

      <Card className="surface-card h-fit">
        <CardHeader>
          <CardTitle className="text-base">Summary</CardTitle>
          <CardDescription>A4 · GBP · tstrade branding</CardDescription>
        </CardHeader>
        <CardContent className="space-y-2 text-sm">
          <div className="flex justify-between gap-3">
            <span className="text-muted-foreground">Lines</span>
            <span className="tabular-nums">
              {lines.filter((line) => line.title.trim()).length}
            </span>
          </div>
          <div className="flex justify-between gap-3">
            <span className="text-muted-foreground">Subtotal</span>
            <span className="tabular-nums">{formatGbp(totals.subtotal)}</span>
          </div>
          {totals.shipping > 0 ? (
            <div className="flex justify-between gap-3">
              <span className="text-muted-foreground">Shipping</span>
              <span className="tabular-nums">{formatGbp(totals.shipping)}</span>
            </div>
          ) : null}
          {totals.tax > 0 ? (
            <div className="flex justify-between gap-3">
              <span className="text-muted-foreground">Tax / VAT</span>
              <span className="tabular-nums">{formatGbp(totals.tax)}</span>
            </div>
          ) : null}
          <div className="flex justify-between gap-3 border-t border-border/60 pt-2 text-base font-semibold">
            <span>Total</span>
            <span className="tabular-nums">{formatGbp(totals.total)}</span>
          </div>
          <p className="pt-2 text-xs text-muted-foreground">
            Open PDF to print opens a new tab — use the browser print dialog and
            choose A4.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
