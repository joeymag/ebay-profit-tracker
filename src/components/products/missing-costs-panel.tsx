"use client";

import { useMemo, useRef, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { channelStyles, type SalesChannel } from "@/lib/orders/channel";
import {
  filterMissingCostRows,
  isUnusuallyLargeCost,
  LARGE_COST_RULE_TEXT,
  parseCostInput,
  type MissingCostChannel,
  type MissingCostRow,
} from "@/lib/products/missing-costs";
import { cn } from "@/lib/utils";

type MissingCostsPanelProps = {
  initialRows: MissingCostRow[];
  supplierCodeAvailable: boolean;
  writesBlocked: boolean;
};

const CHANNELS: Array<MissingCostChannel | "all"> = [
  "all",
  "eBay",
  "Amazon",
  "Temu",
  "Other",
];

export function MissingCostsPanel({
  initialRows,
  supplierCodeAvailable,
  writesBlocked,
}: MissingCostsPanelProps) {
  const [rows, setRows] = useState(initialRows);
  const [query, setQuery] = useState("");
  const [liveOnly, setLiveOnly] = useState(false);
  const [soldRecently, setSoldRecently] = useState(false);
  const [channel, setChannel] = useState<MissingCostChannel | "all">("all");
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [savingSku, setSavingSku] = useState<string | null>(null);
  const inputRefs = useRef<Record<string, HTMLInputElement | null>>({});

  const [addSku, setAddSku] = useState("");
  const [addName, setAddName] = useState("");
  const [addCost, setAddCost] = useState("");
  const [addSupplier, setAddSupplier] = useState("");
  const [addError, setAddError] = useState<string | null>(null);
  const [addSaving, setAddSaving] = useState(false);

  const visible = useMemo(
    () =>
      filterMissingCostRows(rows, {
        live: liveOnly,
        soldRecently,
        channel,
        query,
      }),
    [rows, liveOnly, soldRecently, channel, query],
  );

  function focusNext(sku: string) {
    const index = visible.findIndex((row) => row.sku === sku);
    const next = visible[index + 1];
    if (next) {
      inputRefs.current[next.sku]?.focus();
      inputRefs.current[next.sku]?.select();
    }
  }

  async function saveRow(sku: string) {
    const parsed = parseCostInput(drafts[sku] ?? "");
    if (!parsed.ok) {
      setErrors((current) => ({ ...current, [sku]: parsed.error }));
      return;
    }

    if (isUnusuallyLargeCost(parsed.value, null)) {
      const confirmed = window.confirm(
        `This cost is unusually large (£${parsed.value.toFixed(2)}). ${LARGE_COST_RULE_TEXT} Save it anyway?`,
      );
      if (!confirmed) {
        return;
      }
    }

    setSavingSku(sku);
    setErrors((current) => {
      const next = { ...current };
      delete next[sku];
      return next;
    });

    try {
      const previewRes = await fetch(
        `/api/products/missing-costs/preview?sku=${encodeURIComponent(sku)}&unitCost=${encodeURIComponent(String(parsed.value))}`,
      );
      const previewData = await previewRes.json();
      if (!previewData.ok) {
        setErrors((current) => ({
          ...current,
          [sku]: previewData.error ?? "Could not preview save",
        }));
        return;
      }

      const fillCount = previewData.preview.ordersWouldFill as number;
      const unchangedCount = previewData.preview.ordersAlreadyHaveCost as number;
      const confirmed = window.confirm(
        `Save £${parsed.value.toFixed(2)} as the cost per pack sold, before VAT, for ${sku}?\n\n` +
          `${fillCount} order${fillCount === 1 ? "" : "s"} created on or after 27 June 2026 would be filled.\n` +
          `${unchangedCount} order${unchangedCount === 1 ? "" : "s"} already have a cost and would be left unchanged.\n\n` +
          `Orders before 27 June 2026, hand-typed costs, and orders that cannot be fully costed will not be changed.`,
      );
      if (!confirmed) {
        return;
      }

      const saveRes = await fetch("/api/products/missing-costs/save", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sku, unitCost: parsed.value }),
      });
      const saveData = await saveRes.json();
      if (!saveData.ok) {
        setErrors((current) => ({
          ...current,
          [sku]: saveData.error ?? "Save failed",
        }));
        return;
      }

      setRows((current) => current.filter((row) => row.sku !== sku));
      focusNext(sku);
    } catch {
      setErrors((current) => ({ ...current, [sku]: "Could not save" }));
    } finally {
      setSavingSku(null);
    }
  }

  async function addProduct() {
    const parsed = parseCostInput(addCost);
    if (!addSku.trim() || !addName.trim()) {
      setAddError("SKU and name are required.");
      return;
    }
    if (!parsed.ok) {
      setAddError(parsed.error);
      return;
    }
    if (isUnusuallyLargeCost(parsed.value, null)) {
      const confirmed = window.confirm(
        `This cost is unusually large (£${parsed.value.toFixed(2)}). ${LARGE_COST_RULE_TEXT} Add the product anyway?`,
      );
      if (!confirmed) {
        return;
      }
    }

    setAddSaving(true);
    setAddError(null);
    try {
      const res = await fetch("/api/products/missing-costs/add", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sku: addSku,
          title: addName,
          unitCost: parsed.value,
          supplierCode: supplierCodeAvailable ? addSupplier : undefined,
        }),
      });
      const data = await res.json();
      if (!data.ok) {
        setAddError(data.error ?? "Could not add product");
        return;
      }
      setAddSku("");
      setAddName("");
      setAddCost("");
      setAddSupplier("");
    } catch {
      setAddError("Could not add product");
    } finally {
      setAddSaving(false);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      {writesBlocked ? (
        <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm">
          Local preview is on. Saves, product adds, and marketplace calls are
          blocked so live data is not changed.
        </div>
      ) : null}

      <div className="surface-card flex flex-col gap-4 p-5">
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex min-w-[16rem] flex-1 flex-col gap-1 text-sm">
            Search name, SKU, or option details
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search name, SKU, or option details"
            />
          </label>
          <Button
            type="button"
            variant={liveOnly ? "default" : "outline"}
            onClick={() => setLiveOnly((value) => !value)}
          >
            Live
          </Button>
          <Button
            type="button"
            variant={soldRecently ? "default" : "outline"}
            onClick={() => setSoldRecently((value) => !value)}
          >
            Sold recently
          </Button>
        </div>
        <div className="flex flex-wrap gap-2">
          {CHANNELS.map((value) => (
            <Button
              key={value}
              type="button"
              size="sm"
              variant={channel === value ? "default" : "outline"}
              onClick={() => setChannel(value)}
            >
              {value === "all" ? "All channels" : value}
            </Button>
          ))}
        </div>
        <p className="text-sm text-muted-foreground">
          {visible.length.toLocaleString("en-GB")} of{" "}
          {rows.length.toLocaleString("en-GB")} products with no cost. Blank
          cost means unknown. Products sold in the last 90 days are listed
          first, most units sold at the top. Live means an active eBay listing
          or a buyable Amazon listing matched by SKU. {LARGE_COST_RULE_TEXT}
        </p>
      </div>

      <div className="surface-card overflow-hidden">
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className="pl-6">Product</TableHead>
                <TableHead>SKU</TableHead>
                <TableHead>Channel</TableHead>
                <TableHead className="text-right">Sold 90 days</TableHead>
                <TableHead className="pr-6">
                  Cost per pack sold, before VAT
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {visible.length === 0 ? (
                <TableRow>
                  <TableCell
                    colSpan={5}
                    className="h-24 text-center text-muted-foreground"
                  >
                    No missing-cost products match these filters.
                  </TableCell>
                </TableRow>
              ) : (
                visible.map((row, index) => (
                  <TableRow
                    key={row.sku}
                    className={
                      index % 2 === 0
                        ? "border-border/40 bg-muted/20"
                        : "border-border/40"
                    }
                  >
                    <TableCell className="min-w-0 whitespace-normal pl-6 align-top">
                      <p className="font-medium leading-snug">{row.name}</p>
                      {row.optionDetailsUnknown ? (
                        <p className="text-sm text-muted-foreground">
                          Option details unknown
                        </p>
                      ) : row.optionDetails ? (
                        <p className="text-sm text-muted-foreground">
                          {row.optionDetails}
                        </p>
                      ) : null}
                      {row.live ? (
                        <p className="text-xs text-muted-foreground">Live</p>
                      ) : null}
                    </TableCell>
                    <TableCell className="align-top">
                      <Badge
                        variant="outline"
                        className="max-w-full truncate bg-background font-mono text-sm"
                        title={row.sku}
                      >
                        {row.sku}
                      </Badge>
                    </TableCell>
                    <TableCell className="align-top">
                      <div className="flex flex-wrap gap-1">
                        {row.channels.map((value) => (
                          <Badge
                            key={value}
                            variant="outline"
                            className={channelStyles[value as SalesChannel].badge}
                          >
                            {value}
                          </Badge>
                        ))}
                      </div>
                    </TableCell>
                    <TableCell className="align-top text-right tabular-nums">
                      {row.unitsSold90d.toLocaleString("en-GB")}
                    </TableCell>
                    <TableCell className="pr-6 align-top">
                      <div className="flex flex-col gap-1">
                        <div className="relative w-36">
                          <span className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-sm text-muted-foreground">
                            £
                          </span>
                          <Input
                            ref={(node) => {
                              inputRefs.current[row.sku] = node;
                            }}
                            type="text"
                            inputMode="decimal"
                            aria-label="Cost per pack sold, before VAT"
                            placeholder="0.00"
                            value={drafts[row.sku] ?? ""}
                            disabled={savingSku === row.sku}
                            onChange={(event) => {
                              const value = event.target.value;
                              setDrafts((current) => ({
                                ...current,
                                [row.sku]: value,
                              }));
                              setErrors((current) => {
                                const next = { ...current };
                                delete next[row.sku];
                                return next;
                              });
                            }}
                            onKeyDown={(event) => {
                              if (event.key === "Enter") {
                                event.preventDefault();
                                void saveRow(row.sku);
                              }
                            }}
                            className={cn(
                              "pl-7 text-right tabular-nums",
                              errors[row.sku] && "border-destructive",
                            )}
                          />
                        </div>
                        {errors[row.sku] ? (
                          <span className="text-xs text-destructive">
                            {errors[row.sku]}
                          </span>
                        ) : null}
                      </div>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>
      </div>

      <div className="surface-card flex flex-col gap-4 p-5">
        <div>
          <h2 className="text-lg font-semibold">Add product</h2>
          <p className="text-sm text-muted-foreground">
            Creates the product in this app only. Shopify, eBay, Amazon, and
            Temu are not changed. Existing orders are not recalculated.
          </p>
        </div>
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
          <label className="flex flex-col gap-1 text-sm">
            SKU
            <Input
              value={addSku}
              onChange={(event) => setAddSku(event.target.value)}
            />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            Name
            <Input
              value={addName}
              onChange={(event) => setAddName(event.target.value)}
            />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            Cost excluding VAT
            <Input
              value={addCost}
              onChange={(event) => setAddCost(event.target.value)}
              inputMode="decimal"
            />
          </label>
          {supplierCodeAvailable ? (
            <label className="flex flex-col gap-1 text-sm">
              Supplier code (optional)
              <Input
                value={addSupplier}
                onChange={(event) => setAddSupplier(event.target.value)}
              />
            </label>
          ) : null}
        </div>
        {addError ? (
          <p className="text-sm text-destructive">{addError}</p>
        ) : null}
        <div>
          <Button type="button" onClick={() => void addProduct()} disabled={addSaving}>
            Add product
          </Button>
        </div>
      </div>
    </div>
  );
}
