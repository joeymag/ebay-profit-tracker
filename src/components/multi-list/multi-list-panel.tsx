"use client";

import { useMemo, useState } from "react";
import { BadgeCheck, Loader2, Plus, Upload } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  isPlaceholderImageUrl,
  parseSupplierFeedJson,
  type SupplierFeedProduct,
} from "@/lib/multi-list/supplier-feed";
import { cn } from "@/lib/utils";

type Channel = "amazon" | "ebay" | "temu";

type ChannelDraft = {
  title: string;
  description: string;
  bulletPoints: string;
  imageUrls: string;
  price: string;
  listPrice: string;
  currency: string;
  quantity: string;
  categoryHint: string;
  categoryId: string;
  productType: string;
  brand: string;
  barcode: string;
  weightGrams: string;
  lengthCm: string;
  widthCm: string;
  heightCm: string;
  shipmentLimitDay: string;
};

type PushResponse =
  | { ok: true; message: string }
  | { ok: false; error: string };

const fieldClass =
  "border-input bg-background placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-ring/50 flex min-h-[5rem] w-full rounded-lg border px-3 py-2 text-sm shadow-xs outline-none focus-visible:ring-[3px]";

function emptyDraft(): ChannelDraft {
  return {
    title: "",
    description: "",
    bulletPoints: "",
    imageUrls: "",
    price: "",
    listPrice: "",
    currency: "GBP",
    quantity: "10",
    categoryHint: "",
    categoryId: "",
    productType: "PRODUCT",
    brand: "Blue Spot Tools",
    barcode: "",
    weightGrams: "100",
    lengthCm: "10",
    widthCm: "20",
    heightCm: "30",
    shipmentLimitDay: "2",
  };
}

function draftFromProduct(product: SupplierFeedProduct): ChannelDraft {
  const draft = emptyDraft();
  draft.title = product.name;
  draft.description = [
    product.description,
    product.packageContents ? `Package contents: ${product.packageContents}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
  draft.bulletPoints = product.bulletPoints.join("\n");
  draft.imageUrls = product.imageUrls.join("\n");
  draft.categoryHint = product.categories[0] ?? "";
  draft.barcode = product.barcode ?? "";
  if (product.heightCm != null) draft.heightCm = String(product.heightCm);
  if (product.lengthCm != null) draft.lengthCm = String(product.lengthCm);
  if (product.widthCm != null) draft.widthCm = String(product.widthCm);
  const brandHint = product.categories.find((c) => /blue spot/i.test(c));
  if (brandHint) draft.brand = "Blue Spot Tools";
  if (product.id.startsWith("blank-")) {
    draft.brand = "";
    draft.quantity = "1";
  }
  return draft;
}

function createBlankProduct(): SupplierFeedProduct {
  return {
    id: `blank-${crypto.randomUUID()}`,
    barcode: null,
    stockCode: "",
    name: "Untitled product",
    description: "",
    packageContents: null,
    heightCm: null,
    lengthCm: null,
    widthCm: null,
    bulletPoints: [],
    categories: [],
    imageUrls: [],
    raw: {},
  };
}

function listedOnTemu(product: SupplierFeedProduct, codes: Set<string>) {
  return [product.stockCode, product.barcode ?? ""].some((value) => {
    const key = value.trim().toLowerCase();
    return key.length > 0 && codes.has(key);
  });
}

function lines(value: string): string[] {
  return value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

export function MultiListPanel() {
  const [products, setProducts] = useState<SupplierFeedProduct[]>([]);
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [channel, setChannel] = useState<Channel>("temu");
  const [drafts, setDrafts] = useState<Record<Channel, ChannelDraft>>({
    amazon: emptyDraft(),
    ebay: emptyDraft(),
    temu: emptyDraft(),
  });
  const [importError, setImportError] = useState<string | null>(null);
  const [importMessage, setImportMessage] = useState<string | null>(null);
  const [pushError, setPushError] = useState<string | null>(null);
  const [pushSuccess, setPushSuccess] = useState<string | null>(null);
  const [pushing, setPushing] = useState(false);
  const [temuCodes, setTemuCodes] = useState<Set<string>>(new Set());
  const [temuCheck, setTemuCheck] = useState<
    "idle" | "loading" | "ready" | "error"
  >("idle");
  const [temuCheckError, setTemuCheckError] = useState<string | null>(null);

  const selected = useMemo(
    () => products.find((product) => product.id === selectedId) ?? null,
    [products, selectedId],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return products;
    return products.filter((product) => {
      const haystack = [
        product.stockCode,
        product.barcode,
        product.name,
        product.categories.join(" "),
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [products, query]);

  const draft = drafts[channel];

  function selectProduct(product: SupplierFeedProduct) {
    setSelectedId(product.id);
    setPushError(null);
    setPushSuccess(null);
    const base = draftFromProduct(product);
    setDrafts({
      amazon: { ...base },
      ebay: { ...base },
      temu: { ...base },
    });
  }

  function updateDraft(patch: Partial<ChannelDraft>) {
    setDrafts((prev) => ({
      ...prev,
      [channel]: { ...prev[channel], ...patch },
    }));
  }

  function updateSelectedProduct(patch: Partial<SupplierFeedProduct>) {
    if (!selectedId) return;
    setProducts((current) =>
      current.map((product) =>
        product.id === selectedId ? { ...product, ...patch } : product,
      ),
    );
  }

  function startBlank() {
    const product = createBlankProduct();
    setImportError(null);
    setImportMessage(null);
    setProducts((current) => [product, ...current]);
    selectProduct(product);
  }

  async function loadTemuListed() {
    setTemuCheck("loading");
    setTemuCheckError(null);
    try {
      const response = await fetch("/api/multi-list/temu-listed");
      const payload = (await response.json()) as
        | { ok: true; codes: string[] }
        | { ok: false; error: string };
      if (!payload.ok) {
        setTemuCheck("error");
        setTemuCheckError(payload.error);
        return;
      }
      setTemuCodes(
        new Set(
          payload.codes
            .map((code) => code.trim().toLowerCase())
            .filter(Boolean),
        ),
      );
      setTemuCheck("ready");
    } catch {
      setTemuCheck("error");
      setTemuCheckError("Could not check which products are already on Temu.");
    }
  }

  function rememberTemuListing(product: SupplierFeedProduct) {
    setTemuCodes((current) => {
      const next = new Set(current);
      for (const value of [product.stockCode, product.barcode ?? ""]) {
        const key = value.trim().toLowerCase();
        if (key) next.add(key);
      }
      return next;
    });
  }

  async function onImportFile(file: File) {
    setImportError(null);
    setImportMessage(null);
    setPushError(null);
    setPushSuccess(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as unknown;
      const incoming = parseSupplierFeedJson(parsed);
      if (!incoming.length) {
        setImportError("No products found in that JSON file.");
        return;
      }
      const existingIds = new Set(products.map((product) => product.id));
      const added = incoming.filter((product) => !existingIds.has(product.id));
      const skipped = incoming.length - added.length;
      if (!added.length) {
        setImportError("Those products are already in the list.");
        return;
      }
      setProducts((current) => [...current, ...added]);
      selectProduct(added[0]!);
      const addedLabel = `${added.length.toLocaleString()} product${added.length === 1 ? "" : "s"}`;
      setImportMessage(
        skipped > 0
          ? `Added ${addedLabel}. ${skipped.toLocaleString()} already in the list were skipped.`
          : `Added ${addedLabel}.`,
      );
      void loadTemuListed();
    } catch {
      setImportError("Could not parse that JSON feed.");
    }
  }

  async function pushCurrent() {
    if (!selected) return;
    setPushing(true);
    setPushError(null);
    setPushSuccess(null);

    const payload = {
      sku: selected.stockCode,
      title: draft.title.trim(),
      description: draft.description.trim(),
      descriptionHtml: `<p>${draft.description
        .trim()
        .replace(/\n/g, "<br/>")}</p>`,
      bulletPoints: lines(draft.bulletPoints),
      imageUrls: lines(draft.imageUrls),
      price: draft.price.trim(),
      listPrice: draft.listPrice.trim() || undefined,
      currency: draft.currency.trim() || "GBP",
      quantity: draft.quantity.trim(),
      categoryHint: draft.categoryHint.trim() || undefined,
      categoryId: draft.categoryId.trim() || undefined,
      productType: draft.productType.trim() || "PRODUCT",
      brand: draft.brand.trim() || undefined,
      barcode: draft.barcode.trim() || selected.barcode || undefined,
      weightGrams: draft.weightGrams.trim(),
      lengthCm: draft.lengthCm.trim(),
      widthCm: draft.widthCm.trim(),
      heightCm: draft.heightCm.trim(),
      shipmentLimitDay: draft.shipmentLimitDay.trim(),
      conditionId: 1000,
      dispatchDays: draft.shipmentLimitDay.trim(),
    };

    try {
      const response = await fetch(`/api/multi-list/push/${channel}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const result = (await response.json()) as PushResponse;
      if (!result.ok) {
        setPushError(result.error);
        return;
      }
      setPushSuccess(result.message);
      if (channel === "temu") rememberTemuListing(selected);
    } catch {
      setPushError(`Could not push to ${channel}.`);
    } finally {
      setPushing(false);
    }
  }

  return (
    <div className="space-y-6">
      <Card className="surface-card">
        <CardHeader>
          <CardTitle>Add products</CardTitle>
          <CardDescription>
            Start with a blank product and type the details, or add products
            from a supplier JSON file (for example Blue Spot{" "}
            <code className="text-xs">productlist-*.json</code>). Extra files
            are added to the list.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
            <Button type="button" variant="outline" onClick={startBlank}>
              <Plus className="size-4" />
              Start blank
            </Button>
            <Input
              type="file"
              accept="application/json,.json"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void onImportFile(file);
                event.target.value = "";
              }}
            />
            {products.length > 0 ? (
              <p className="text-sm text-muted-foreground">
                {products.length.toLocaleString()} products
              </p>
            ) : null}
          </div>
          {importMessage ? (
            <p className="text-sm text-muted-foreground">{importMessage}</p>
          ) : null}
          {importError ? (
            <p className="text-sm text-destructive">{importError}</p>
          ) : null}
        </CardContent>
      </Card>

      {products.length > 0 ? (
        <div className="grid gap-6 lg:grid-cols-[18rem_minmax(0,1fr)]">
          <Card className="surface-card h-fit">
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center justify-between gap-2 text-base">
                <span className="flex items-center gap-2">
                  Products
                  {temuCheck === "loading" ? (
                    <Loader2 className="size-3.5 animate-spin text-muted-foreground" />
                  ) : null}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2"
                  onClick={startBlank}
                >
                  <Plus className="size-3.5" />
                  Blank
                </Button>
              </CardTitle>
              <Input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search stock code / name"
              />
            </CardHeader>
            <CardContent className="max-h-[70vh] space-y-1 overflow-y-auto p-2">
              {filtered.slice(0, 200).map((product) => (
                <button
                  key={product.id}
                  type="button"
                  onClick={() => selectProduct(product)}
                  className={cn(
                    "w-full rounded-md px-2.5 py-2 text-left text-sm transition-colors",
                    selectedId === product.id
                      ? "bg-primary/10 text-foreground"
                      : "hover:bg-muted/60",
                  )}
                >
                  <span className="flex items-center gap-1.5 font-mono text-xs text-muted-foreground">
                    {product.stockCode}
                    {listedOnTemu(product, temuCodes) ? (
                      <BadgeCheck
                        className="size-3.5 text-emerald-600"
                        aria-label="Already on Temu"
                      />
                    ) : null}
                  </span>
                  <span className="line-clamp-2 leading-snug">{product.name}</span>
                </button>
              ))}
              {temuCheck === "ready" ? (
                <p className="px-2 py-1 text-xs text-muted-foreground">
                  <BadgeCheck className="mr-1 inline size-3.5 text-emerald-600" />
                  Already listed on Temu
                </p>
              ) : null}
              {temuCheckError ? (
                <p className="px-2 py-1 text-xs text-destructive">{temuCheckError}</p>
              ) : null}
              {filtered.length > 200 ? (
                <p className="px-2 py-1 text-xs text-muted-foreground">
                  Showing 200 of {filtered.length}. Refine search to narrow.
                </p>
              ) : null}
            </CardContent>
          </Card>

          <div className="space-y-4">
            <div className="flex flex-wrap gap-2">
              {(
                [
                  ["temu", "Temu"],
                  ["amazon", "Amazon"],
                  ["ebay", "eBay"],
                ] as const
              ).map(([id, label]) => (
                <Button
                  key={id}
                  type="button"
                  variant={channel === id ? "default" : "outline"}
                  onClick={() => {
                    setChannel(id);
                    setPushError(null);
                    setPushSuccess(null);
                  }}
                >
                  {label}
                </Button>
              ))}
            </div>

            {selected ? (
              <Card className="surface-card">
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-lg">
                    {selected.name}
                    {listedOnTemu(selected, temuCodes) ? (
                      <BadgeCheck
                        className="size-5 shrink-0 text-emerald-600"
                        aria-label="Already on Temu"
                      />
                    ) : null}
                  </CardTitle>
                  <CardDescription>
                    {selected.stockCode.trim()
                      ? `Stock ${selected.stockCode}`
                      : "Add a stock code before pushing"}
                    {selected.barcode ? ` · Barcode ${selected.barcode}` : ""}
                    {listedOnTemu(selected, temuCodes)
                      ? " · Already on Temu"
                      : ""}
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <label className="text-sm font-medium">Stock code</label>
                      <Input
                        value={selected.stockCode}
                        onChange={(event) =>
                          updateSelectedProduct({
                            stockCode: event.target.value,
                          })
                        }
                        placeholder="SKU used on the marketplace"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <label className="text-sm font-medium">Title</label>
                      <Input
                        value={draft.title}
                        onChange={(event) => {
                          const title = event.target.value;
                          updateDraft({ title });
                          updateSelectedProduct({
                            name: title.trim() || "Untitled product",
                          });
                        }}
                      />
                    </div>

                    <div className="space-y-1.5">
                      <label className="text-sm font-medium">Price</label>
                      <Input
                        value={draft.price}
                        onChange={(event) =>
                          updateDraft({ price: event.target.value })
                        }
                        placeholder="9.99"
                        inputMode="decimal"
                      />
                    </div>

                    <div className="space-y-1.5">
                      <label className="text-sm font-medium">Quantity</label>
                      <Input
                        value={draft.quantity}
                        onChange={(event) =>
                          updateDraft({ quantity: event.target.value })
                        }
                        inputMode="numeric"
                      />
                    </div>

                    <div className="space-y-1.5">
                      <label className="text-sm font-medium">Currency</label>
                      <Input
                        value={draft.currency}
                        onChange={(event) =>
                          updateDraft({ currency: event.target.value })
                        }
                      />
                    </div>

                    <div className="space-y-1.5">
                      <label className="text-sm font-medium">Barcode</label>
                      <Input
                        value={draft.barcode}
                        onChange={(event) => {
                          const barcode = event.target.value;
                          updateDraft({ barcode });
                          updateSelectedProduct({
                            barcode: barcode.trim() || null,
                          });
                        }}
                      />
                    </div>

                    {channel === "temu" ? (
                      <>
                        <div className="space-y-1.5">
                          <label className="text-sm font-medium">
                            Category hint
                          </label>
                          <Input
                            value={draft.categoryHint}
                            onChange={(event) =>
                              updateDraft({ categoryHint: event.target.value })
                            }
                            placeholder="Socket Sets"
                          />
                        </div>
                        <div className="space-y-1.5">
                          <label className="text-sm font-medium">
                            List price (optional)
                          </label>
                          <Input
                            value={draft.listPrice}
                            onChange={(event) =>
                              updateDraft({ listPrice: event.target.value })
                            }
                            inputMode="decimal"
                          />
                        </div>
                      </>
                    ) : null}

                    {channel === "amazon" ? (
                      <>
                        <div className="space-y-1.5">
                          <label className="text-sm font-medium">
                            Product type
                          </label>
                          <Input
                            value={draft.productType}
                            onChange={(event) =>
                              updateDraft({ productType: event.target.value })
                            }
                            placeholder="PRODUCT / HAND_TOOL"
                          />
                        </div>
                        <div className="space-y-1.5">
                          <label className="text-sm font-medium">Brand</label>
                          <Input
                            value={draft.brand}
                            onChange={(event) =>
                              updateDraft({ brand: event.target.value })
                            }
                          />
                        </div>
                      </>
                    ) : null}

                    {channel === "ebay" ? (
                      <div className="space-y-1.5 sm:col-span-2">
                        <label className="text-sm font-medium">
                          eBay category ID
                        </label>
                        <Input
                          value={draft.categoryId}
                          onChange={(event) =>
                            updateDraft({ categoryId: event.target.value })
                          }
                          placeholder="Required — e.g. 20718"
                        />
                      </div>
                    ) : null}
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-sm font-medium">
                      Image URLs (one per line)
                    </label>
                    <textarea
                      value={draft.imageUrls}
                      onChange={(event) =>
                        updateDraft({ imageUrls: event.target.value })
                      }
                      rows={3}
                      className={fieldClass}
                      placeholder="https://..."
                    />
                    {lines(draft.imageUrls).length > 0 ? (
                      <div className="flex flex-wrap gap-2 pt-1">
                        {lines(draft.imageUrls)
                          .slice(0, 6)
                          .map((url) => (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              key={url}
                              src={url}
                              alt=""
                              className="size-16 rounded border border-border/60 object-cover bg-muted"
                            />
                          ))}
                      </div>
                    ) : null}
                    {lines(draft.imageUrls).some(isPlaceholderImageUrl) ? (
                      <p className="text-sm text-amber-700 dark:text-amber-400">
                        These feed URLs look like Magento placeholders (not real
                        product photos). Replace them before pushing, or listings
                        will use the grey placeholder image.
                      </p>
                    ) : null}
                    {lines(draft.imageUrls).length === 0 ? (
                      <p className="text-sm text-muted-foreground">
                        Paste a direct image link for each photo, one per line.
                      </p>
                    ) : null}
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-sm font-medium">Description</label>
                    <textarea
                      value={draft.description}
                      onChange={(event) =>
                        updateDraft({ description: event.target.value })
                      }
                      rows={5}
                      className={fieldClass}
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-sm font-medium">
                      Bullet points (one per line)
                    </label>
                    <textarea
                      value={draft.bulletPoints}
                      onChange={(event) =>
                        updateDraft({ bulletPoints: event.target.value })
                      }
                      rows={3}
                      className={fieldClass}
                    />
                  </div>

                  {channel === "temu" ? (
                    <div className="grid gap-4 sm:grid-cols-4">
                      <div className="space-y-1.5">
                        <label className="text-sm font-medium">Weight (g)</label>
                        <Input
                          value={draft.weightGrams}
                          onChange={(event) =>
                            updateDraft({ weightGrams: event.target.value })
                          }
                        />
                      </div>
                      <div className="space-y-1.5">
                        <label className="text-sm font-medium">L (cm)</label>
                        <Input
                          value={draft.lengthCm}
                          onChange={(event) =>
                            updateDraft({ lengthCm: event.target.value })
                          }
                        />
                      </div>
                      <div className="space-y-1.5">
                        <label className="text-sm font-medium">W (cm)</label>
                        <Input
                          value={draft.widthCm}
                          onChange={(event) =>
                            updateDraft({ widthCm: event.target.value })
                          }
                        />
                      </div>
                      <div className="space-y-1.5">
                        <label className="text-sm font-medium">H (cm)</label>
                        <Input
                          value={draft.heightCm}
                          onChange={(event) =>
                            updateDraft({ heightCm: event.target.value })
                          }
                        />
                      </div>
                    </div>
                  ) : null}

                  {pushError ? (
                    <p className="text-sm text-destructive">{pushError}</p>
                  ) : null}
                  {pushSuccess ? (
                    <p className="text-sm text-emerald-700 dark:text-emerald-400">
                      {pushSuccess}
                    </p>
                  ) : null}

                  <Button
                    type="button"
                    disabled={
                      pushing ||
                      !selected.stockCode.trim() ||
                      !draft.title.trim() ||
                      !draft.price.trim() ||
                      !draft.imageUrls.trim() ||
                      (channel === "ebay" && !draft.categoryId.trim())
                    }
                    onClick={() => void pushCurrent()}
                  >
                    {pushing ? (
                      <>
                        <Loader2 className="size-4 animate-spin" />
                        Pushing…
                      </>
                    ) : (
                      <>
                        <Upload className="size-4" />
                        Push to{" "}
                        {channel === "temu"
                          ? "Temu"
                          : channel === "amazon"
                            ? "Amazon"
                            : "eBay"}
                      </>
                    )}
                  </Button>
                </CardContent>
              </Card>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
