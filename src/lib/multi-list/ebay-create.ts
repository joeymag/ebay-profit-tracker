import {
  ebayTradingCall,
  escapeXml,
  extractXmlTag,
} from "@/lib/ebay/trading-client";

export type EbayMultiListInput = {
  sku: string;
  title: string;
  descriptionHtml: string;
  price: number;
  quantity: number;
  currency?: string;
  categoryId: string;
  conditionId?: number;
  imageUrls: string[];
  dispatchDays?: number;
};

/**
 * Create a new fixed-price eBay listing via Trading API AddFixedPriceItem.
 */
export async function createEbayListingFromFeed(
  input: EbayMultiListInput,
): Promise<{ itemId: string | null; fees: string | null }> {
  const sku = input.sku.trim();
  const title = input.title.trim().slice(0, 80);
  const categoryId = input.categoryId.trim();
  const images = input.imageUrls.map((url) => url.trim()).filter(Boolean);
  const price = input.price;
  const quantity = Math.max(1, Math.round(input.quantity));
  const currency = (input.currency || "GBP").trim().toUpperCase();
  const conditionId = input.conditionId ?? 1000;
  const dispatchDays = Math.max(1, Math.round(input.dispatchDays ?? 2));

  if (!sku) throw new Error("SKU is required.");
  if (!title) throw new Error("Title is required.");
  if (!categoryId) throw new Error("eBay category ID is required.");
  if (!Number.isFinite(price) || price <= 0) {
    throw new Error("A valid price is required.");
  }
  if (images.length === 0) {
    throw new Error("At least one image URL is required.");
  }

  const description = input.descriptionHtml.trim() || `<p>${escapeXml(title)}</p>`;
  const pictureXml = images
    .slice(0, 12)
    .map((url) => `<PictureURL>${escapeXml(url)}</PictureURL>`)
    .join("\n");

  const body = `
  <ErrorLanguage>en_GB</ErrorLanguage>
  <WarningLevel>High</WarningLevel>
  <Item>
    <Title>${escapeXml(title)}</Title>
    <Description><![CDATA[${description}]]></Description>
    <PrimaryCategory>
      <CategoryID>${escapeXml(categoryId)}</CategoryID>
    </PrimaryCategory>
    <StartPrice currencyID="${escapeXml(currency)}">${price.toFixed(2)}</StartPrice>
    <CategoryMappingAllowed>true</CategoryMappingAllowed>
    <ConditionID>${conditionId}</ConditionID>
    <Country>GB</Country>
    <Currency>${escapeXml(currency)}</Currency>
    <DispatchTimeMax>${dispatchDays}</DispatchTimeMax>
    <ListingDuration>GTC</ListingDuration>
    <ListingType>FixedPriceItem</ListingType>
    <PictureDetails>
      ${pictureXml}
    </PictureDetails>
    <Quantity>${quantity}</Quantity>
    <ReturnPolicy>
      <ReturnsAcceptedOption>ReturnsAccepted</ReturnsAcceptedOption>
      <RefundOption>MoneyBack</RefundOption>
      <ReturnsWithinOption>Days_30</ReturnsWithinOption>
      <ShippingCostPaidByOption>Buyer</ShippingCostPaidByOption>
    </ReturnPolicy>
    <ShippingDetails>
      <ShippingType>Flat</ShippingType>
      <ShippingServiceOptions>
        <ShippingServicePriority>1</ShippingServicePriority>
        <ShippingService>UK_OtherCourier24</ShippingService>
        <ShippingServiceCost currencyID="${escapeXml(currency)}">0.00</ShippingServiceCost>
      </ShippingServiceOptions>
    </ShippingDetails>
    <Site>UK</Site>
    <SKU>${escapeXml(sku)}</SKU>
  </Item>`;

  const xml = await ebayTradingCall("AddFixedPriceItem", body);
  const itemId = extractXmlTag(xml, "ItemID");
  const fee = extractXmlTag(xml, "Fee");

  if (!itemId) {
    throw new Error("eBay did not return an ItemID for the new listing.");
  }

  return { itemId, fees: fee };
}
