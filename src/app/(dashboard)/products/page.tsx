import Link from "next/link";

import { DashboardHeader } from "@/components/layout/dashboard-header";
import { LineItemImage } from "@/components/orders/line-item-image";
import { ProductSearchFilterBar } from "@/components/filters/product-search-filter-bar";
import { BackfillMarkupCostsButton } from "@/components/products/backfill-markup-costs-button";
import { ImportTemuListingsButton } from "@/components/products/import-temu-listings-button";
import { LinkTemuProductsButton } from "@/components/products/link-temu-products-button";
import { MissingCostsPanel } from "@/components/products/missing-costs-panel";
import {
  MarkupFilterBar,
  type MarkupFilter,
} from "@/components/products/markup-filter-bar";
import { MarkupStatusCell } from "@/components/products/markup-status-cell";
import { PrintBagLabelButton } from "@/components/products/print-bag-label-button";
import { ProductCostInput } from "@/components/products/product-cost-input";
import { SyncProductsButton } from "@/components/products/sync-products-button";
import { getSkusSoldBelowMarkupTarget } from "@/lib/orders/recent-order-markup";
import { Badge } from "@/components/ui/badge";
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
import { getChannelSellPricesBySku } from "@/lib/products/channel-prices";
import {
  buildChannelMarkup,
  summarizeProductMarkup,
  TARGET_MARKUP_RATE,
  type ProductMarkupSummary,
} from "@/lib/products/markup";
import { filterProductsBySearch } from "@/lib/products/search";
import { isLocalPreviewWriteBlocked } from "@/lib/local-preview/write-guard";
import { listMissingCostRows } from "@/lib/products/missing-costs-store";
import { getProducts, syncProductsFromShopify } from "@/lib/products/store";
import type { Product } from "@/lib/products/types";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import { cn } from "@/lib/utils";

export const dynamic = "force-dynamic";

type ProductsPageProps = {
  searchParams: Promise<{ q?: string; markup?: string; view?: string }>;
};

function ProductsViewTabs({ active }: { active: "catalog" | "missing-costs" }) {
  return (
    <div className="flex flex-wrap gap-2">
      <Link
        href="/products"
        className={cn(
          "rounded-lg border px-3 py-1.5 text-sm transition-colors",
          active === "catalog"
            ? "border-primary bg-primary/10 text-foreground"
            : "border-border/70 text-muted-foreground hover:bg-muted/50",
        )}
      >
        Catalog
      </Link>
      <Link
        href="/products?view=missing-costs"
        className={cn(
          "rounded-lg border px-3 py-1.5 text-sm transition-colors",
          active === "missing-costs"
            ? "border-primary bg-primary/10 text-foreground"
            : "border-border/70 text-muted-foreground hover:bg-muted/50",
        )}
      >
        Missing costs
      </Link>
    </div>
  );
}

type ProductWithMarkup = Product & {
  markup: ProductMarkupSummary;
};

function parseMarkupFilter(value: string | undefined): MarkupFilter {
  if (
    value === "below" ||
    value === "above" ||
    value === "incomplete" ||
    value === "sold-below"
  ) {
    return value;
  }
  return "all";
}

function enrichWithMarkup(
  products: Product[],
  prices: Awaited<ReturnType<typeof getChannelSellPricesBySku>>,
): ProductWithMarkup[] {
  return products.map((product) => {
    const key = product.sku.trim().toLowerCase();
    const channels = [
      buildChannelMarkup({
        channel: "eBay",
        sellPrice: prices.ebayBySku.get(key) ?? null,
        currency: "GBP",
        unitCost: product.unitCost,
      }),
      buildChannelMarkup({
        channel: "Amazon",
        sellPrice: prices.amazonBySku.get(key) ?? null,
        currency: "GBP",
        unitCost: product.unitCost,
      }),
      buildChannelMarkup({
        channel: "Temu",
        sellPrice: product.temuPrice,
        currency: product.temuPriceCurrency || "GBP",
        unitCost: product.unitCost,
      }),
    ];

    return {
      ...product,
      markup: summarizeProductMarkup(channels),
    };
  });
}

export default async function ProductsPage({ searchParams }: ProductsPageProps) {
  const params = await searchParams;
  const searchQuery = params.q?.trim() ?? "";
  const markupFilter = parseMarkupFilter(params.markup);
  const view = params.view === "missing-costs" ? "missing-costs" : "catalog";
  const configured = isSupabaseConfigured();
  const writesBlocked = isLocalPreviewWriteBlocked();

  if (view === "missing-costs") {
    const missing = configured
      ? await listMissingCostRows()
      : { rows: [], supplierCodeAvailable: false };

    return (
      <>
        <DashboardHeader
          title="Products"
          description="Missing costs — enter the cost per pack sold, before VAT"
        />
        <div className="flex flex-1 flex-col gap-6 p-5 md:p-10">
          <ProductsViewTabs active="missing-costs" />
          {!configured ? (
            <p className="text-muted-foreground">
              Add Supabase env vars to use the products catalog.
            </p>
          ) : (
            <MissingCostsPanel
              initialRows={missing.rows}
              supplierCodeAvailable={missing.supplierCodeAvailable}
              writesBlocked={writesBlocked}
            />
          )}
        </div>
      </>
    );
  }

  let products = configured ? await getProducts() : [];

  if (configured && products.length === 0 && !writesBlocked) {
    await syncProductsFromShopify();
    products = await getProducts();
  }

  const channelPrices = configured
    ? await getChannelSellPricesBySku()
    : { ebayBySku: new Map(), amazonBySku: new Map() };
  const soldBelowSkus = configured
    ? await getSkusSoldBelowMarkupTarget(30)
    : new Set<string>();
  const withMarkup = enrichWithMarkup(products, channelPrices);
  const searched = filterProductsBySearch(withMarkup, searchQuery);

  const isSoldBelow = (product: ProductWithMarkup) =>
    soldBelowSkus.has(product.sku.trim().toLowerCase());

  const counts = {
    all: searched.length,
    "sold-below": searched.filter(isSoldBelow).length,
    below: searched.filter((product) => product.markup.status === "below").length,
    above: searched.filter((product) => product.markup.status === "above").length,
    incomplete: searched.filter((product) => product.markup.status === "incomplete")
      .length,
  };

  const filteredProducts =
    markupFilter === "all"
      ? searched
      : markupFilter === "sold-below"
        ? searched.filter(isSoldBelow)
        : searched.filter((product) => product.markup.status === markupFilter);

  const withCost = products.filter((p) => p.unitCost != null).length;
  const missingCost = products.length - withCost;
  const targetPercent = Math.round(TARGET_MARKUP_RATE * 100);

  return (
    <>
      <DashboardHeader
        title="Products"
        description={`Unit costs vs sell prices — target ${targetPercent}% markup on cost`}
      />
      <div className="flex flex-1 flex-col gap-6 p-5 md:p-10">
        <ProductsViewTabs active="catalog" />
        {!configured ? (
          <Card className="surface-card">
            <CardHeader>
              <CardTitle>Supabase required</CardTitle>
              <CardDescription>
                Add Supabase env vars to use the products catalog.
              </CardDescription>
            </CardHeader>
          </Card>
        ) : (
          <>
            <div className="surface-card flex flex-col gap-4 p-5">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-4">
                  <SyncProductsButton />
                  <ImportTemuListingsButton />
                  <LinkTemuProductsButton />
                  <BackfillMarkupCostsButton />
                  <ProductSearchFilterBar className="min-w-[16rem] flex-1" />
                </div>
                <p className="text-base text-muted-foreground">
                  {searchQuery
                    ? `${filteredProducts.length} of ${products.length} matching`
                    : `${products.length} products`}
                  {" · "}
                  {withCost} with cost set
                  {missingCost > 0 ? ` · ${missingCost} need cost` : ""}
                </p>
              </div>
              <MarkupFilterBar
                active={markupFilter}
                query={searchQuery}
                counts={counts}
              />
              <p className="text-sm text-muted-foreground">
                Markup = (sell price − unit cost) ÷ unit cost. Target is{" "}
                {targetPercent}%. Listing filters use synced eBay / Amazon /
                Temu prices. &quot;Sold below 40% (30d)&quot; uses actual order
                line sell vs catalog cost over the last 30 days — run{" "}
                <span className="font-medium text-foreground">
                  Fill costs · last 30 days
                </span>{" "}
                first so Orders also show green/red for that window.
              </p>
            </div>

            <Card className="surface-card overflow-hidden">
              <CardHeader className="border-b border-border/50 bg-muted/20">
                <CardTitle>Product catalog</CardTitle>
                <CardDescription>
                  Enter the cost you pay per unit (ex-VAT). Channels at or above{" "}
                  {targetPercent}% show green; below target show red with the
                  sell price needed to hit {targetPercent}%.
                  {searchQuery ? ` Showing matches for “${searchQuery}”.` : ""}
                </CardDescription>
              </CardHeader>
              <CardContent className="px-0 pb-0 pt-0">
                <div className="overflow-x-auto">
                  <Table className="table-fixed">
                    <TableHeader>
                      <TableRow className="hover:bg-transparent">
                        <TableHead className="w-16 pl-6" />
                        <TableHead className="w-[24%]">Product</TableHead>
                        <TableHead className="w-[12%]">SKU</TableHead>
                        <TableHead className="w-[12%]">Temu SKU</TableHead>
                        <TableHead className="w-[12%]">Unit cost</TableHead>
                        <TableHead className="w-[18%]">
                          {targetPercent}% markup
                        </TableHead>
                        <TableHead className="w-[8%] text-right">
                          In orders
                        </TableHead>
                        <TableHead className="w-[8%] pr-6 text-right">
                          Label
                        </TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {products.length === 0 ? (
                        <TableRow>
                          <TableCell
                            colSpan={8}
                            className="h-24 whitespace-normal text-center text-muted-foreground"
                          >
                            Click &quot;Sync from Shopify&quot; to load your
                            product catalog.
                          </TableCell>
                        </TableRow>
                      ) : filteredProducts.length === 0 ? (
                        <TableRow>
                          <TableCell
                            colSpan={8}
                            className="h-24 whitespace-normal text-center text-muted-foreground"
                          >
                            {markupFilter === "all"
                              ? `No products match “${searchQuery}”.`
                              : markupFilter === "sold-below"
                                ? "No products sold below 40% in the last 30 days (or costs are missing — run Fill costs · last 30 days)."
                                : "No products in this markup filter."}
                          </TableCell>
                        </TableRow>
                      ) : (
                        filteredProducts.map((product, i) => (
                          <TableRow
                            key={product.sku}
                            className={
                              i % 2 === 0
                                ? "border-border/40 bg-muted/20"
                                : "border-border/40"
                            }
                          >
                            <TableCell className="pl-6 align-top">
                              <LineItemImage
                                src={product.imageUrl}
                                alt={product.title}
                              />
                            </TableCell>
                            <TableCell className="min-w-0 whitespace-normal align-top text-base font-medium">
                              <p className="line-clamp-2 break-words leading-snug">
                                {product.title}
                              </p>
                            </TableCell>
                            <TableCell className="min-w-0 align-top whitespace-normal">
                              <Badge
                                variant="outline"
                                className="max-w-full truncate bg-background font-mono text-sm font-medium"
                                title={product.sku}
                              >
                                {product.sku}
                              </Badge>
                            </TableCell>
                            <TableCell className="min-w-0 align-top whitespace-normal">
                              {product.temuSku ? (
                                <Badge
                                  variant="outline"
                                  className="max-w-full truncate border-orange-500/30 bg-orange-500/10 font-mono text-sm font-medium text-orange-800 dark:text-orange-300"
                                  title={product.temuSku}
                                >
                                  {product.temuSku}
                                </Badge>
                              ) : (
                                <span className="text-muted-foreground">—</span>
                              )}
                            </TableCell>
                            <TableCell className="align-top whitespace-normal">
                              <ProductCostInput
                                sku={product.sku}
                                initialCost={product.unitCost}
                              />
                            </TableCell>
                            <TableCell className="align-top whitespace-normal">
                              <MarkupStatusCell summary={product.markup} />
                            </TableCell>
                            <TableCell className="text-right tabular-nums text-muted-foreground">
                              {product.orderLineCount}
                            </TableCell>
                            <TableCell className="pr-6 text-right">
                              <PrintBagLabelButton sku={product.sku} />
                            </TableCell>
                          </TableRow>
                        ))
                      )}
                    </TableBody>
                  </Table>
                </div>
              </CardContent>
            </Card>
          </>
        )}
      </div>
    </>
  );
}
