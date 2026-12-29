export type StoredLineItem = {
  id: number;
  title: string;
  quantity: number;
  sku: string | null;
  /** Temu marketplace SKU ID from line item properties. */
  temuSku: string | null;
  price: number;
  productId: number | null;
  variantId: number | null;
  imageUrl: string | null;
  /** Unit cost from products catalog (matched by SKU). */
  unitCost: number | null;
};

export type StoredShippingAddress = {
  address1: string | null;
  address2: string | null;
  city: string | null;
  province: string | null;
  zip: string | null;
  country: string | null;
  countryCode: string | null;
  phone: string | null;
};

export type StoredOrder = {
  shopifyId: number;
  orderNumber: string;
  createdAt: string;
  /** Set when Shopify cancels the order (financial_status may still be "paid"). */
  cancelledAt: string | null;
  financialStatus: string;
  fulfillmentStatus: string | null;
  /** Shopify order tags (e.g. eBay-GB for eBay channel orders). */
  tags: string | null;
  /** Buyer / ship-to name from Shopify. */
  buyerName: string | null;
  /** eBay buyer username from Shopify name, e.g. janedoe123 from "Jane Doe (janedoe123)". */
  ebayUsername: string | null;
  /** eBay marketplace order ID from Shopify note attributes. */
  ebayOrderId: string | null;
  /** Amazon marketplace order ID from Shopify note attributes. */
  amazonOrderId: string | null;
  /** Temu parent order SN from Shopify note attributes. */
  temuOrderId: string | null;
  /** Amazon deliver-by deadline from Shopify note attributes. */
  amazonDeliverByAt: string | null;
  /** eBay deliver-by deadline from Shopify note attributes. */
  ebayDeliverByAt: string | null;
  /** Ship-to address from Shopify (shipping, then billing fallback). */
  shippingAddress: StoredShippingAddress | null;
  /** Geocoded coordinates for mapping order origins. */
  latitude: number | null;
  longitude: number | null;
  /** Human-readable region from geocoder (e.g. local authority / county). */
  geocodeRegion: string | null;
  geocodedAt: string | null;
  currency: string;
  revenue: number;
  /** Amount refunded to the buyer. Profit uses revenue minus this amount. */
  refundAmount: number;
  refundedAt: string | null;
  subtotal: number;
  tax: number;
  /** Shipping charged to the customer. */
  shippingCharged: number;
  /** Postage paid via Shopify shipping label purchase. */
  shippingLabelCost: number | null;
  /**
   * Shopify ShippingLabel GID from in-app label purchase.
   * Used to reprint the label PDF via Admin API.
   */
  shippingLabelGid: string | null;
  /** eBay final value fee rate (decimal, e.g. 0.128 = 12.8%). */
  ebayFeeRate: number | null;
  /** eBay promoted listings / ads fee rate (decimal). */
  ebayAdsFeeRate: number | null;
  /** Actual total eBay fees from Finances API (GBP, incl VAT where applicable). */
  ebayFeesActual: number | null;
  /** Actual eBay promoted listings / ads fee from Finances API. */
  ebayAdsFeeActual: number | null;
  /** When eBay fees were last synced from Finances API. */
  ebayFeesSyncedAt: string | null;
  /** Actual Amazon marketplace fees from Finances API (GBP, incl VAT where applicable). */
  amazonFeesActual: number | null;
  /** Actual Amazon advertising fees from Finances API. */
  amazonAdsFeeActual: number | null;
  /** When Amazon fees were last synced from Finances API. */
  amazonFeesSyncedAt: string | null;
  /** Deferred Amazon marketplace fees, used for tracker profit until released. */
  amazonFeesDeferred?: number | null;
  /** Deferred Amazon advertising fees. */
  amazonAdsFeeDeferred?: number | null;
  /** released when amazonFeesActual is set; deferred when only deferred fees exist. */
  amazonFeeStatus?: "deferred" | "released" | null;
  amazonFeesDeferredSyncedAt?: string | null;
  /** VAT-inclusive Amazon label cost, net of label refunds. */
  amazonLabelCost?: number | null;
  amazonLabelStatus?: "deferred" | "released" | null;
  amazonLabelSyncedAt?: string | null;
  amazonPostageSource?:
    | "amazon_label"
    | "amazon_label_deferred"
    | "flat_2_69"
    | "shopify_label"
    | "manual"
    | "fba"
    | "none"
    | null;
  amazonFba?: boolean | null;
  /** VAT-inclusive Amazon return-label cost. Not outbound postage. */
  amazonReturnLabelCost?: number | null;
  amazonReturnLabelStatus?: "deferred" | "released" | null;
  /** Dry-run only: apply the new Amazon rules even before the cutoff. */
  ignoreAmazonFeesPostageCutoff?: boolean;
  /** Actual Temu service/platform fees from Temu finance (GBP, tax inclusive where applicable). */
  temuFeesActual: number | null;
  /** Actual Temu adjustments such as delayed fulfilment deductions (GBP). */
  temuAdjustmentActual: number | null;
  /** When Temu fees were last synced from the Temu API. */
  temuFeesSyncedAt: string | null;
  /** Settled Temu Order Payment total, already net of the Temu fee. */
  temuPayoutActual?: number | null;
  /** Settled Temu refund from finance Refund rows, stored as a positive amount. */
  temuRefundActual?: number | null;
  /** Set when a settled Temu Order Payment has been imported. */
  temuSettledAt?: string | null;
  /** True when a settled Order Payment row exists for this Temu order. */
  temuSettlementPaymentExists?: boolean | null;
  /** Sum of settlement Refund rows as a positive amount. */
  temuSettlementRefund?: number | null;
  /** Signed Temu label purchase/adjustment totals linked by csv_order_id. */
  temuLabelSignedTotals?: number[] | null;
  /** VAT-inclusive postage used for Temu profit. Does not replace shippingLabelCost. */
  temuPostageGross?: number | null;
  temuPostageSource?: string | null;
  temuPostageReason?: string | null;
  temuPostageUnclassified?: boolean | null;
  /** Product/unit cost (ex-VAT from catalog or manual entry). */
  productCost: number | null;
  /** When true, product cost was set manually and should not be overwritten by catalog. */
  productCostManual: boolean;
  /** eBay / buyer-selected service (shipping_lines). */
  shippingService: string | null;
  /** Actual carrier from Shopify fulfillment label. */
  shippingCarrier: string | null;
  trackingNumbers: string[];
  trackingUrl: string | null;
  /** Shopify fulfillment shipment_status, e.g. in_transit, delivered. */
  shipmentStatus: string | null;
  /** When Shopify recorded delivery (fulfillment event or update time). */
  deliveredAt: string | null;
  itemCount: number;
  /** Amazon marketplace fee from Finances when released or deferred fees are known. */
  platformFee: number | null;
  /** Total cost (product + postage + platform fees). */
  cost: number | null;
  profit: number | null;
  lineItems: StoredLineItem[];
};

export type OrdersDatabase = {
  syncedAt: string | null;
  orders: StoredOrder[];
};
