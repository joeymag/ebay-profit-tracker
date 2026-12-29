import { buildProductCatalog } from "@/lib/products/costs";
import {
  buildCatalogSkuIndex,
  findDuplicateSku,
  parseCostInput,
  planOrderFill,
  previewMissingCostSave,
  type SavePreview,
} from "@/lib/products/missing-costs";
import {
  loadMissingCostsCatalog,
  previewSaveForSku,
} from "@/lib/products/missing-costs-store";
import { createSupabaseAdmin } from "@/lib/supabase/client";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import { refreshTouchedTemuOrdersByShopifyId } from "@/lib/temu/refresh-order-financials";

export type SaveMissingCostResult = {
  sku: string;
  unitCost: number;
  ordersFilled: number;
  ordersAlreadyHaveCost: number;
};

function catalogWithSavedCost(
  catalog: Awaited<ReturnType<typeof loadMissingCostsCatalog>>,
  productSku: string,
  unitCost: number,
) {
  const catalogRows = catalog.catalogProducts.map((row) => ({
    sku: row.sku,
    unitCost:
      row.sku.trim().toLowerCase() === productSku.trim().toLowerCase()
        ? unitCost
        : row.unitCost,
    defaultPostage: row.defaultPostage,
    temuSku: row.temuSku,
  }));
  const aliasRows = catalog.aliases.map((alias) => {
    const owner = catalogRows.find(
      (row) =>
        row.sku.trim().toLowerCase() === alias.catalogSku.trim().toLowerCase(),
    );
    return {
      sku: alias.temuSku,
      unitCost: owner?.unitCost ?? null,
      defaultPostage: owner?.defaultPostage ?? null,
      temuSku: alias.temuSku,
    };
  });
  return buildProductCatalog([...catalogRows, ...aliasRows]);
}

export async function previewMissingCostSaveForSku(
  sku: string,
  unitCostRaw: string | number,
): Promise<SavePreview> {
  const parsed =
    typeof unitCostRaw === "number"
      ? Number.isFinite(unitCostRaw) && unitCostRaw >= 0
        ? { ok: true as const, value: unitCostRaw }
        : { ok: false as const, error: "Cost must be a non-negative number." }
      : parseCostInput(unitCostRaw);
  if (!parsed.ok) {
    throw new Error(parsed.error);
  }
  return previewSaveForSku(sku, parsed.value);
}

export async function saveMissingCost(input: {
  sku: string;
  unitCost: number;
}): Promise<SaveMissingCostResult> {
  if (!isSupabaseConfigured()) {
    throw new Error("Products require Supabase configuration.");
  }

  const sku = input.sku.trim();
  if (!sku) {
    throw new Error("SKU is required.");
  }
  if (!Number.isFinite(input.unitCost) || input.unitCost < 0) {
    throw new Error("Cost must be a non-negative number.");
  }

  const catalog = await loadMissingCostsCatalog({
    ordersSinceIso: "2026-06-26T23:00:00.000Z",
  });
  const product = catalog.products.find(
    (row) => row.sku.trim().toLowerCase() === sku.toLowerCase(),
  );
  if (!product) {
    throw new Error("Product not found.");
  }

  const preview = previewMissingCostSave({
    productSku: product.sku,
    unitCost: input.unitCost,
    products: catalog.catalogProducts,
    aliases: catalog.aliases,
    orders: catalog.orders,
  });

  const supabase = createSupabaseAdmin();
  const { error: productError } = await supabase
    .from("products")
    .update({
      unit_cost: input.unitCost,
      updated_at: new Date().toISOString(),
    })
    .eq("sku", product.sku);

  if (productError) {
    throw new Error(productError.message);
  }

  const costCatalog = catalogWithSavedCost(
    catalog,
    product.sku,
    input.unitCost,
  );
  const index = buildCatalogSkuIndex(catalog.products, catalog.aliases);
  const fillIds = new Set(preview.fillShopifyIds);
  const filledShopifyIds: number[] = [];
  let ordersFilled = 0;

  for (const order of catalog.orders) {
    if (!fillIds.has(order.shopifyId)) {
      continue;
    }

    const plan = planOrderFill({
      order,
      catalog: costCatalog,
      productSku: product.sku,
      index,
    });
    if (plan.action !== "fill" || plan.productCost == null) {
      continue;
    }

    const { data: current, error: readError } = await supabase
      .from("orders")
      .select("shopify_id, product_cost, product_cost_manual, created_at")
      .eq("shopify_id", order.shopifyId)
      .maybeSingle();
    if (readError) {
      throw new Error(readError.message);
    }
    if (!current) {
      continue;
    }
    if (current.product_cost_manual || current.product_cost != null) {
      continue;
    }
    if (
      new Date(current.created_at).getTime() <
      new Date("2026-06-26T23:00:00.000Z").getTime()
    ) {
      continue;
    }

    const { error: updateError } = await supabase
      .from("orders")
      .update({
        product_cost: plan.productCost,
        cost: plan.cost ?? null,
        profit: plan.profit ?? null,
      })
      .eq("shopify_id", order.shopifyId)
      .is("product_cost", null)
      .eq("product_cost_manual", false);

    if (updateError) {
      throw new Error(updateError.message);
    }
    ordersFilled += 1;
    filledShopifyIds.push(order.shopifyId);
  }

  if (filledShopifyIds.length) {
    await refreshTouchedTemuOrdersByShopifyId(filledShopifyIds);
  }

  return {
    sku: product.sku,
    unitCost: input.unitCost,
    ordersFilled,
    ordersAlreadyHaveCost: preview.ordersAlreadyHaveCost,
  };
}

export async function addCatalogProduct(input: {
  sku: string;
  title: string;
  unitCost: number;
  supplierCode?: string | null;
}): Promise<{
  sku: string;
  title: string;
  unitCost: number;
  supplierCode: string | null;
}> {
  if (!isSupabaseConfigured()) {
    throw new Error("Products require Supabase configuration.");
  }

  const sku = input.sku.trim();
  const title = input.title.trim();
  if (!sku) {
    throw new Error("SKU is required.");
  }
  if (!title) {
    throw new Error("Name is required.");
  }
  if (!Number.isFinite(input.unitCost) || input.unitCost < 0) {
    throw new Error("Cost must be a non-negative number.");
  }

  const catalog = await loadMissingCostsCatalog();
  const duplicate = findDuplicateSku({
    sku,
    products: catalog.products,
    aliases: catalog.aliases,
  });
  if (duplicate) {
    throw new Error(duplicate);
  }

  const supabase = createSupabaseAdmin();
  const payload: {
    sku: string;
    title: string;
    unit_cost: number;
    updated_at: string;
    supplier_code?: string | null;
  } = {
    sku,
    title,
    unit_cost: input.unitCost,
    updated_at: new Date().toISOString(),
  };

  const supplierCode = input.supplierCode?.trim() || null;
  if (catalog.supplierCodeAvailable && supplierCode) {
    payload.supplier_code = supplierCode;
  }

  const { error } = await supabase.from("products").insert(payload);
  if (error) {
    if (payload.supplier_code && /supplier_code/i.test(error.message)) {
      const { supplier_code: _ignored, ...withoutSupplier } = payload;
      const retry = await supabase.from("products").insert(withoutSupplier);
      if (retry.error) {
        throw new Error(retry.error.message);
      }
    } else if (/duplicate|unique/i.test(error.message)) {
      throw new Error(`SKU ${sku} already exists.`);
    } else {
      throw new Error(error.message);
    }
  }

  return {
    sku,
    title,
    unitCost: input.unitCost,
    supplierCode: catalog.supplierCodeAvailable ? supplierCode : null,
  };
}
