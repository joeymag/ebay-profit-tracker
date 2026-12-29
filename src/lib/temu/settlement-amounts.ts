import { roundMoney, splitInclusiveStandardVat } from "@/lib/quickbooks/money";

export type TemuAmountApiFields = {
  customerPaid: number | null;
  retailPriceTotalTaxIncl: number | null;
  retailPriceTotalTaxExcl: number | null;
  shipAmountTotalTaxIncl: number | null;
  shippingAmountTotal: number | null;
  shipTaxAmount: number | null;
  productTaxAmount: number | null;
  taxTotal: number | null;
  taxTotalAfterDiscount: number | null;
  discountFromTEMU: number | null;
  discountFromSeller: number | null;
  temuTaxTotal: number | null;
};

export type TemuSettlementAmountColumns = {
  retail_price: number;
  platform_discount: number;
  seller_discount: number;
  service_fee: number;
  platform_incentive: number;
  shipping: number;
  platform_incentive_shipping: number;
  product_tax: number;
  platform_incentive_tax: number;
  shipping_tax: number;
  buyer_gross: number;
  settlement_tax: number;
};

function money(value: number | null | undefined): number {
  return value == null || !Number.isFinite(value) ? 0 : roundMoney(value);
}

function exclusiveFromInclusive(inclusive: number): number {
  return splitInclusiveStandardVat(inclusive).netSale;
}

export function temuGrossFromSettlementColumns(columns: {
  retail_price?: number | null;
  platform_discount?: number | null;
  seller_discount?: number | null;
  platform_incentive?: number | null;
  shipping?: number | null;
  platform_incentive_shipping?: number | null;
  product_tax?: number | null;
  platform_incentive_tax?: number | null;
  shipping_tax?: number | null;
}): number {
  return roundMoney(
    money(columns.retail_price) +
      money(columns.platform_discount) +
      money(columns.seller_discount) +
      money(columns.platform_incentive) +
      money(columns.shipping) +
      money(columns.platform_incentive_shipping) +
      money(columns.product_tax) +
      money(columns.platform_incentive_tax) +
      money(columns.shipping_tax),
  );
}

export function reconstructTemuSettlementAmounts(input: {
  payout: number;
  storedRetailGross: number | null;
  storedTax: number | null;
  storedShippingCharged: number | null;
  api: TemuAmountApiFields | null;
}): TemuSettlementAmountColumns {
  const api = input.api;
  const payout = money(input.payout);
  const storedShipping = money(input.storedShippingCharged);
  const retailIncl = money(api?.retailPriceTotalTaxIncl);
  let shippingIncl = money(api?.shipAmountTotalTaxIncl);
  let shippingFromApi = money(api?.shippingAmountTotal);
  let shippingTax = money(api?.shipTaxAmount);
  if (shippingIncl <= 0 && storedShipping > 0) {
    shippingIncl = storedShipping;
    const shippingSplit = splitInclusiveStandardVat(shippingIncl);
    shippingFromApi = shippingSplit.netSale;
    shippingTax = shippingSplit.vatAmount;
  }
  const retailGross = roundMoney(retailIncl + shippingIncl);
  let paid = money(api?.customerPaid);
  if (paid <= 0) {
    const storedRetail = money(input.storedRetailGross);
    paid =
      storedRetail + 0.009 >= payout
        ? storedRetail
        : roundMoney(storedRetail + storedShipping);
    if (paid <= 0) paid = retailGross;
  }

  const discountIncl = money(api?.discountFromTEMU);
  const sellerDiscountIncl = money(api?.discountFromSeller);
  const incentiveTax = money(api?.temuTaxTotal);
  const taxAfter = money(api?.taxTotalAfterDiscount) || money(input.storedTax);
  const taxTotal = money(api?.taxTotal) || taxAfter;
  const productTaxAfter = roundMoney(Math.max(0, taxAfter - shippingTax));

  let buyerGross = paid;
  let incentiveIncl = 0;
  if (payout > paid + 0.009) {
    if (retailGross + 0.009 >= payout) {
      buyerGross = retailGross;
      incentiveIncl = roundMoney(retailGross - paid);
    } else {
      buyerGross = payout;
      incentiveIncl = roundMoney(payout - paid);
    }
  }

  const retailPrice = money(api?.retailPriceTotalTaxExcl) || exclusiveFromInclusive(retailIncl);
  const shipping = shippingFromApi || exclusiveFromInclusive(shippingIncl);
  const platformDiscount = discountIncl
    ? -exclusiveFromInclusive(discountIncl)
    : 0;
  const sellerDiscount = sellerDiscountIncl
    ? -exclusiveFromInclusive(sellerDiscountIncl)
    : 0;
  const incentiveEx = incentiveIncl ? exclusiveFromInclusive(incentiveIncl) : 0;
  const columns: TemuSettlementAmountColumns = {
    retail_price: retailPrice,
    platform_discount: platformDiscount,
    seller_discount: sellerDiscount,
    service_fee: 0,
    platform_incentive: incentiveEx,
    shipping,
    platform_incentive_shipping: 0,
    product_tax: productTaxAfter || roundMoney(Math.max(0, taxTotal - shippingTax)),
    platform_incentive_tax: incentiveTax,
    shipping_tax: shippingTax,
    buyer_gross: buyerGross,
    settlement_tax: roundMoney(
      (productTaxAfter || roundMoney(Math.max(0, taxTotal - shippingTax))) +
        incentiveTax +
        shippingTax,
    ),
  };

  const summed = temuGrossFromSettlementColumns(columns);
  columns.buyer_gross = summed || buyerGross;
  const fee = roundMoney(Math.max(0, columns.buyer_gross - payout));
  columns.service_fee = fee === 0 ? 0 : -fee;
  return columns;
}

export function temuServiceFeeFromSettlement(serviceFee: number | null | undefined): number | null {
  if (serviceFee == null) return null;
  return roundMoney(Math.abs(serviceFee));
}
