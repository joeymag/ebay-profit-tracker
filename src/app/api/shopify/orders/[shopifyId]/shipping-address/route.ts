import { NextResponse } from "next/server";

import { getStoredOrderByShopifyId } from "@/lib/orders/store";
import { updateShopifyOrderShippingAddress } from "@/lib/shopify/update-order-address";
import { createSupabaseAdmin } from "@/lib/supabase/client";
import { isSupabaseConfigured } from "@/lib/supabase/config";

type RouteContext = {
  params: Promise<{ shopifyId: string }>;
};

type Body = {
  firstName?: string;
  lastName?: string;
  address1?: string;
  address2?: string;
  city?: string;
  province?: string;
  zip?: string;
  countryCode?: string;
  phone?: string;
};

export async function POST(request: Request, context: RouteContext) {
  const { shopifyId: rawId } = await context.params;
  const shopifyId = Number(rawId);
  if (!Number.isFinite(shopifyId)) {
    return NextResponse.json({ ok: false, error: "Invalid order id." }, { status: 400 });
  }

  const existing = await getStoredOrderByShopifyId(shopifyId);
  if (!existing) {
    return NextResponse.json({ ok: false, error: "Order not found." }, { status: 404 });
  }

  let body: Body;
  try {
    body = (await request.json()) as Body;
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid JSON body." }, { status: 400 });
  }

  const firstName = body.firstName?.trim() ?? "";
  const lastName = body.lastName?.trim() ?? "";
  const address1 = body.address1?.trim() ?? "";
  const city = body.city?.trim() ?? "";
  const zip = body.zip?.trim() ?? "";
  const countryCode = (body.countryCode?.trim() || "GB").toUpperCase();

  try {
    await updateShopifyOrderShippingAddress(shopifyId, {
      firstName,
      lastName,
      address1,
      address2: body.address2 ?? null,
      city,
      province: body.province ?? null,
      zip,
      countryCode,
      phone: body.phone ?? null,
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Could not update Shopify.";
    return NextResponse.json({ ok: false, error: message }, { status: 400 });
  }

  const buyerName = [firstName, lastName].filter(Boolean).join(" ");
  const savedCountryCode = countryCode === "UK" ? "GB" : countryCode;
  const countryName =
    savedCountryCode === "GB"
      ? "United Kingdom"
      : savedCountryCode === "US"
        ? "United States"
        : savedCountryCode;
  if (isSupabaseConfigured()) {
    const supabase = createSupabaseAdmin();
    const { error } = await supabase
      .from("orders")
      .update({
        buyer_name: buyerName || existing.buyerName,
        shipping_address1: address1,
        shipping_address2: body.address2?.trim() || null,
        shipping_city: city,
        shipping_province: body.province?.trim() || null,
        shipping_zip: zip,
        shipping_country: countryName,
        shipping_country_code: savedCountryCode,
        shipping_phone: body.phone?.trim() || null,
        latitude: null,
        longitude: null,
        geocode_region: null,
        geocoded_at: null,
      })
      .eq("shopify_id", shopifyId);
    if (error) {
      return NextResponse.json(
        {
          ok: true,
          warning: `Saved in Shopify, but the local order was not updated: ${error.message}`,
        },
      );
    }
  }

  return NextResponse.json({ ok: true });
}
