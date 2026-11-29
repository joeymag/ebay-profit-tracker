"use client";

import { useState } from "react";
import { Loader2, PackagePlus, Upload } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";

type AddResponse =
  | {
      ok: true;
      goodsId: string | null;
      externalGoodsId: string | null;
      message: string;
    }
  | { ok: false; error: string };

const fieldClass =
  "border-input bg-background placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-ring/50 flex min-h-[5.5rem] w-full rounded-lg border px-3 py-2 text-sm shadow-xs outline-none focus-visible:ring-[3px]";

export function TemuListingsPanel() {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const [goodsName, setGoodsName] = useState("");
  const [externalSkuId, setExternalSkuId] = useState("");
  const [externalGoodsId, setExternalGoodsId] = useState("");
  const [basePrice, setBasePrice] = useState("");
  const [listPrice, setListPrice] = useState("");
  const [currency, setCurrency] = useState("GBP");
  const [quantity, setQuantity] = useState("10");
  const [categoryHint, setCategoryHint] = useState("");
  const [goodsDesc, setGoodsDesc] = useState("");
  const [bulletPoints, setBulletPoints] = useState("");
  const [imageUrls, setImageUrls] = useState("");
  const [barcode, setBarcode] = useState("");
  const [weightGrams, setWeightGrams] = useState("100");
  const [lengthCm, setLengthCm] = useState("10");
  const [widthCm, setWidthCm] = useState("20");
  const [heightCm, setHeightCm] = useState("30");
  const [shipmentLimitDay, setShipmentLimitDay] = useState("2");

  async function submitToTemu() {
    setSubmitting(true);
    setError(null);
    setSuccess(null);

    try {
      const response = await fetch("/api/temu/goods/add", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          externalGoodsId: externalGoodsId.trim() || externalSkuId.trim(),
          goodsName: goodsName.trim(),
          goodsDesc: goodsDesc.trim() || undefined,
          categoryHint: categoryHint.trim() || undefined,
          bulletPoints: bulletPoints
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter(Boolean),
          shipmentLimitDay: Number.parseInt(shipmentLimitDay, 10) || undefined,
          currency: currency.trim() || "GBP",
          sku: {
            externalSkuId: externalSkuId.trim(),
            images: imageUrls
              .split(/\r?\n/)
              .map((line) => line.trim())
              .filter(Boolean),
            basePrice: basePrice.trim(),
            listPrice: listPrice.trim() || undefined,
            quantity: Number.parseInt(quantity, 10) || 0,
            weightGrams: Number.parseInt(weightGrams, 10) || undefined,
            lengthCm: Number.parseInt(lengthCm, 10) || undefined,
            widthCm: Number.parseInt(widthCm, 10) || undefined,
            heightCm: Number.parseInt(heightCm, 10) || undefined,
            barcode: barcode.trim() || undefined,
          },
        }),
      });
      const payload = (await response.json()) as AddResponse;
      if (!payload.ok) {
        setError(payload.error);
        return;
      }
      setSuccess(payload.message);
    } catch {
      setError("Could not submit the product to Temu.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_18rem]">
      <Card className="surface-card">
        <CardHeader>
          <CardTitle>Create a Temu listing</CardTitle>
          <CardDescription>
            Enter the product details yourself and publish straight to Temu.
            No Shopify product required.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5 sm:col-span-2">
              <label htmlFor="temu-goods-name" className="text-sm font-medium">
                Product name
              </label>
              <Input
                id="temu-goods-name"
                value={goodsName}
                onChange={(event) => setGoodsName(event.target.value)}
                placeholder="M8 A2 Nyloc Nuts Stainless Steel Pack of 50"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="temu-sku" className="text-sm font-medium">
                External SKU
              </label>
              <Input
                id="temu-sku"
                value={externalSkuId}
                onChange={(event) => setExternalSkuId(event.target.value)}
                placeholder="Your seller SKU"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="temu-goods-id" className="text-sm font-medium">
                External goods id
              </label>
              <Input
                id="temu-goods-id"
                value={externalGoodsId}
                onChange={(event) => setExternalGoodsId(event.target.value)}
                placeholder="Defaults to SKU"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="temu-price" className="text-sm font-medium">
                Base price
              </label>
              <Input
                id="temu-price"
                value={basePrice}
                onChange={(event) => setBasePrice(event.target.value)}
                placeholder="4.99"
                inputMode="decimal"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="temu-list-price" className="text-sm font-medium">
                List price (optional)
              </label>
              <Input
                id="temu-list-price"
                value={listPrice}
                onChange={(event) => setListPrice(event.target.value)}
                placeholder="6.99"
                inputMode="decimal"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="temu-currency" className="text-sm font-medium">
                Currency
              </label>
              <Input
                id="temu-currency"
                value={currency}
                onChange={(event) => setCurrency(event.target.value)}
                placeholder="GBP"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="temu-qty" className="text-sm font-medium">
                Quantity
              </label>
              <Input
                id="temu-qty"
                value={quantity}
                onChange={(event) => setQuantity(event.target.value)}
                inputMode="numeric"
              />
            </div>

            <div className="space-y-1.5 sm:col-span-2">
              <label htmlFor="temu-category" className="text-sm font-medium">
                Category hint
              </label>
              <Input
                id="temu-category"
                value={categoryHint}
                onChange={(event) => setCategoryHint(event.target.value)}
                placeholder="e.g. Nuts & Bolts / Fasteners"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="temu-barcode" className="text-sm font-medium">
                Barcode (optional)
              </label>
              <Input
                id="temu-barcode"
                value={barcode}
                onChange={(event) => setBarcode(event.target.value)}
                placeholder="EAN / UPC"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="temu-ship-days" className="text-sm font-medium">
                Ship within (days)
              </label>
              <Input
                id="temu-ship-days"
                value={shipmentLimitDay}
                onChange={(event) => setShipmentLimitDay(event.target.value)}
                inputMode="numeric"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="temu-images" className="text-sm font-medium">
              Image URLs (one per line)
            </label>
            <textarea
              id="temu-images"
              value={imageUrls}
              onChange={(event) => setImageUrls(event.target.value)}
              placeholder="https://..."
              rows={4}
              className={fieldClass}
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="temu-desc" className="text-sm font-medium">
              Description
            </label>
            <textarea
              id="temu-desc"
              value={goodsDesc}
              onChange={(event) => setGoodsDesc(event.target.value)}
              placeholder="Product description for Temu"
              rows={4}
              className={fieldClass}
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="temu-bullets" className="text-sm font-medium">
              Bullet points (one per line)
            </label>
            <textarea
              id="temu-bullets"
              value={bulletPoints}
              onChange={(event) => setBulletPoints(event.target.value)}
              placeholder={"Stainless steel A2\nNylon insert locking\nPack of 50"}
              rows={3}
              className={fieldClass}
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-4">
            <div className="space-y-1.5">
              <label htmlFor="temu-weight" className="text-sm font-medium">
                Weight (g)
              </label>
              <Input
                id="temu-weight"
                value={weightGrams}
                onChange={(event) => setWeightGrams(event.target.value)}
                inputMode="numeric"
              />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="temu-length" className="text-sm font-medium">
                Length (cm)
              </label>
              <Input
                id="temu-length"
                value={lengthCm}
                onChange={(event) => setLengthCm(event.target.value)}
                inputMode="numeric"
              />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="temu-width" className="text-sm font-medium">
                Width (cm)
              </label>
              <Input
                id="temu-width"
                value={widthCm}
                onChange={(event) => setWidthCm(event.target.value)}
                inputMode="numeric"
              />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="temu-height" className="text-sm font-medium">
                Height (cm)
              </label>
              <Input
                id="temu-height"
                value={heightCm}
                onChange={(event) => setHeightCm(event.target.value)}
                inputMode="numeric"
              />
            </div>
          </div>

          {error ? <p className="text-sm text-destructive">{error}</p> : null}
          {success ? (
            <p className="text-sm text-emerald-700 dark:text-emerald-400">
              {success}
            </p>
          ) : null}

          <Button
            type="button"
            disabled={
              submitting ||
              !goodsName.trim() ||
              !externalSkuId.trim() ||
              !basePrice.trim() ||
              !imageUrls.trim()
            }
            onClick={() => void submitToTemu()}
          >
            {submitting ? (
              <>
                <Loader2 className="size-4 animate-spin" />
                Submitting…
              </>
            ) : (
              <>
                <Upload className="size-4" />
                Add to Temu
              </>
            )}
          </Button>
        </CardContent>
      </Card>

      <Card className="surface-card h-fit">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <PackagePlus className="size-4" />
            How it works
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-sm text-muted-foreground">
          <p>
            Fill in the form and publish directly to Temu. Image URLs must be
            publicly reachable so Temu can download them.
          </p>
          <p>
            Required: name, external SKU, base price, and at least one image
            URL. Category is recommended from your title and category hint.
          </p>
          <p>
            A successful create returns a Temu goods id; the listing may still
            need Temu review before it appears for sale.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
