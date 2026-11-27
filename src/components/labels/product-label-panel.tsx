"use client";

import { useMemo, useState } from "react";
import { Printer } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";

export function ProductLabelPanel() {
  const [productText, setProductText] = useState("");
  const [copies, setCopies] = useState("1");

  const labelUrl = useMemo(() => {
    const text = productText.trim();
    if (!text) {
      return null;
    }
    const params = new URLSearchParams({ text });
    const copyCount = Number.parseInt(copies, 10);
    if (Number.isFinite(copyCount) && copyCount > 1) {
      params.set("copies", String(Math.min(50, copyCount)));
    }
    return `/api/products/product-label?${params.toString()}`;
  }, [copies, productText]);

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
      <Card className="surface-card">
        <CardHeader>
          <CardTitle>Print a 4×6 product label</CardTitle>
          <CardDescription>
            Company branding at the top, then your product text underneath.
            Same 4×6 stock as bag labels — no SKU lookup required.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="space-y-1.5">
            <label htmlFor="product-label-text" className="text-sm font-medium">
              Product text
            </label>
            <textarea
              id="product-label-text"
              value={productText}
              onChange={(event) => setProductText(event.target.value)}
              placeholder={"e.g. M8 A2 Nyloc Nuts\nStainless Steel · Pack of 50"}
              rows={5}
              className="border-input bg-background placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-ring/50 flex min-h-[7.5rem] w-full rounded-lg border px-3 py-2 text-sm shadow-xs outline-none focus-visible:ring-[3px]"
            />
          </div>

          <div className="w-full max-w-[7rem] space-y-1.5">
            <label htmlFor="product-label-copies" className="text-sm font-medium">
              Copies
            </label>
            <Input
              id="product-label-copies"
              inputMode="numeric"
              value={copies}
              onChange={(event) => setCopies(event.target.value)}
            />
          </div>

          <Button
            type="button"
            disabled={!labelUrl}
            onClick={() => {
              if (labelUrl) {
                window.open(labelUrl, "_blank", "noopener,noreferrer");
              }
            }}
          >
            <Printer className="size-4" />
            Print 4×6 label
          </Button>
        </CardContent>
      </Card>

      <Card className="surface-card h-fit">
        <CardHeader>
          <CardTitle>Label layout</CardTitle>
          <CardDescription>4&quot; wide × 6&quot; tall thermal label.</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="mx-auto w-[11rem] rounded-sm border border-foreground/30 bg-white p-3 text-center text-zinc-900 shadow-sm">
            <p className="text-[10px] font-bold tracking-wide text-black">
              TS TRADE
            </p>
            <div className="mx-auto mt-2 mb-5 h-px w-10 bg-black" />
            <div className="min-h-[8rem] px-1">
              <p className="whitespace-pre-wrap text-[11px] leading-snug font-semibold">
                {productText.trim() || "Product text"}
              </p>
            </div>
          </div>
          <p className="mt-4 text-sm text-muted-foreground">
            4×6 label · logo at the top, product text centred below. Print on
            your 4×6 label printer.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
