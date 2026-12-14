import { NextResponse } from "next/server";

import { recalculateAllOrderProductCosts } from "@/lib/orders/apply-product-costs";
import {
  getProducts,
  importTemuListings,
  linkTemuProducts,
  syncProductsFromShopify,
} from "@/lib/products/store";
import { isSupabaseConfigured } from "@/lib/supabase/config";

export async function GET() {
  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      { ok: false, error: "Products require Supabase configuration." },
      { status: 400 },
    );
  }

  try {
    const products = await getProducts();
    const withCost = products.filter((p) => p.unitCost != null).length;
    return NextResponse.json({
      ok: true,
      products,
      total: products.length,
      withCost,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to load products";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}

export async function POST(request: Request) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      { ok: false, error: "Products require Supabase configuration." },
      { status: 400 },
    );
  }

  const body = (await request.json().catch(() => ({}))) as { action?: string };

  if (body.action === "import-temu") {
    try {
      const result = await importTemuListings();
      return NextResponse.json({
        ...result,
        message: result.skipped
          ? result.skipReason || "Temu import skipped."
          : `Imported ${result.imported} Temu listing${result.imported === 1 ? "" : "s"} and updated ${result.updated} product price${result.updated === 1 ? "" : "s"}. ${result.withPrice} had a Temu price.`,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to import Temu listings";
      return NextResponse.json({ ok: false, error: message }, { status: 500 });
    }
  }

  if (body.action === "backfill-markup-30d") {
    try {
      const ordersUpdated = await recalculateAllOrderProductCosts({
        sinceDays: 30,
      });
      return NextResponse.json({
        ok: true,
        ordersUpdated,
        message: `Applied catalog costs to ${ordersUpdated.toLocaleString("en-GB")} order${ordersUpdated === 1 ? "" : "s"} from the last 30 days. Open Sold below 40% (30d) to reprice.`,
      });
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "Failed to backfill the last 30 days";
      return NextResponse.json({ ok: false, error: message }, { status: 500 });
    }
  }

  if (body.action === "link-temu") {
    try {
      const result = await linkTemuProducts();
      const ordersUpdated = await recalculateAllOrderProductCosts();
      const linked = result.linkedFromOrders + result.linkedFromTemuApi;
      return NextResponse.json({
        ...result,
        ok: true,
        ordersUpdated,
        message: result.skipped
          ? result.skipReason || "Temu link skipped."
          : `Linked ${linked} Temu SKU(s) to products` +
            (result.temuGoodsSkus
              ? ` (Temu catalog ${result.temuGoodsSkus} SKUs)`
              : "") +
            `. ${result.alreadyLinked} products now have a Temu SKU.`,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to link Temu products";
      return NextResponse.json({ ok: false, error: message }, { status: 500 });
    }
  }

  if (body.action !== "sync-from-shopify") {
    return NextResponse.json(
      {
        ok: false,
        error:
          'Use action "sync-from-shopify", "link-temu", "import-temu", or "backfill-markup-30d".',
      },
      { status: 400 },
    );
  }

  try {
    const result = await syncProductsFromShopify();
    const ordersUpdated = await recalculateAllOrderProductCosts();
    const parts = [
      result.imported
        ? `${result.imported} new`
        : null,
      result.updated
        ? `${result.updated} updated`
        : null,
      result.removed
        ? `${result.removed} removed`
        : null,
    ].filter(Boolean);

    return NextResponse.json({
      ok: true,
      ...result,
      ordersUpdated,
      message: `${parts.join(", ") || "Catalog up to date"}. ${result.total} Shopify products in catalog.`,
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to sync products";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
