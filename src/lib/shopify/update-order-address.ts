import { shopifyAdminGraphql } from "@/lib/shopify/graphql";

export type ShopifyShippingAddressInput = {
  firstName: string;
  lastName: string;
  address1: string;
  address2?: string | null;
  city: string;
  province?: string | null;
  zip: string;
  countryCode: string;
  phone?: string | null;
};

function countryCode(value: string): string {
  const code = value.trim().toUpperCase();
  if (code === "UK") return "GB";
  if (!/^[A-Z]{2}$/.test(code)) {
    throw new Error("Country must be a 2-letter code, such as GB.");
  }
  return code;
}

function required(value: string, label: string): string {
  const trimmed = value.trim();
  if (!trimmed) throw new Error(`${label} is required.`);
  return trimmed;
}

function optional(value: string | null | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed || undefined;
}

export async function updateShopifyOrderShippingAddress(
  shopifyId: number,
  input: ShopifyShippingAddressInput,
): Promise<void> {
  const mailing: Record<string, string> = {
    firstName: required(input.firstName, "First name"),
    lastName: required(input.lastName, "Last name"),
    address1: required(input.address1, "Address line 1"),
    city: required(input.city, "City"),
    zip: required(input.zip, "Postcode"),
    countryCode: countryCode(input.countryCode),
  };
  const address2 = optional(input.address2);
  const province = optional(input.province);
  const phone = optional(input.phone);
  if (address2) mailing.address2 = address2;
  if (province) mailing.province = province;
  if (phone) mailing.phone = phone;

  const data = await shopifyAdminGraphql<{
    orderUpdate: { userErrors: Array<{ message: string }> };
  }>(
    `#graphql
      mutation UpdateOrderShippingAddress($input: OrderInput!) {
        orderUpdate(input: $input) {
          userErrors { field message }
        }
      }
    `,
    {
      input: {
        id: `gid://shopify/Order/${shopifyId}`,
        shippingAddress: mailing,
        billingAddress: mailing,
      },
    },
  );

  const errors = data.orderUpdate.userErrors.map((error) => error.message);
  if (errors.length > 0) {
    throw new Error(errors.join("; "));
  }
}
