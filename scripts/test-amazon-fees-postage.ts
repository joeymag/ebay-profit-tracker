import assert from "node:assert/strict";

import {
  applyAmazonFinancialsToOrder,
  snapshotAmazonOrderFinancials,
  type AmazonFinanceTransaction,
  type AmazonOrderFinancialsRow,
} from "../src/lib/amazon/sync-order-financials";
import {
  AMAZON_FEES_POSTAGE_CUTOFF,
  isAmazonFeesPostageInScope,
} from "../src/lib/orders/amazon-fees-postage-cutoff";
import { computeOrderFinancials, withComputedFinancials } from "../src/lib/orders/financials";
import { computePlatformFee } from "../src/lib/orders/platform-fees";
import { applyCatalogToOrder, buildPostageCatalog, buildProductCatalog } from "../src/lib/products/costs";
import { planOrderFill } from "../src/lib/products/missing-costs";
import { holdDuplicateAmazonOrderJournals } from "../src/lib/quickbooks/import-run";
import { mapOrderToJournal, type SourceOrder } from "../src/lib/quickbooks/order-mapper";
import type { OrderJournalDraft } from "../src/lib/quickbooks/import-types";
import type { StoredOrder } from "../src/lib/orders/types";

const ORDER_ID = "203-1475532-2433142";
const SYNCED_AT = "2026-12-29T12:00:00.000Z";

function shipment(options: {
  status: string;
  orderId?: string;
  commission?: number;
  commissionVat?: number;
  digital?: number;
  fba?: number;
  shippingHb?: number;
  shippingHbVat?: number;
  postedDate?: string;
}): AmazonFinanceTransaction {
  const commission = options.commission ?? 1.29;
  const commissionVat = options.commissionVat ?? 0.26;
  const digital = options.digital ?? 0.03;
  const fees: Array<Record<string, unknown>> = [
    {
      breakdownType: "Commission",
      breakdownAmount: { currencyAmount: -(commission + commissionVat) },
      breakdowns: [
        { breakdownType: "Base", breakdownAmount: { currencyAmount: -commission } },
        { breakdownType: "Tax", breakdownAmount: { currencyAmount: -commissionVat } },
      ],
    },
    {
      breakdownType: "DigitalServicesFee",
      breakdownAmount: { currencyAmount: -digital },
    },
  ];
  if (options.fba != null) {
    fees.push({
      breakdownType: "FBAPerUnitFulfillmentFee",
      breakdownAmount: { currencyAmount: -options.fba },
    });
  }
  if (options.shippingHb != null) {
    const shippingHbVat = options.shippingHbVat ?? 0;
    fees.push({
      breakdownType: "ShippingHB",
      breakdownAmount: {
        currencyAmount: -(options.shippingHb + shippingHbVat),
      },
      breakdowns: [
        {
          breakdownType: "Base",
          breakdownAmount: { currencyAmount: -options.shippingHb },
        },
        {
          breakdownType: "Tax",
          breakdownAmount: { currencyAmount: -shippingHbVat },
        },
      ],
    });
  }
  return {
    transactionType: "Shipment",
    transactionStatus: options.status,
    postedDate: options.postedDate ?? "2026-12-22T14:58:44Z",
    description: "Order Payment",
    relatedIdentifiers: [
      {
        relatedIdentifierName: "ORDER_ID",
        relatedIdentifierValue: options.orderId ?? ORDER_ID,
      },
    ],
    breakdowns: [{ breakdownType: "AmazonFees", breakdowns: fees }],
  };
}

function label(options: {
  status: string;
  amount: number;
  orderId?: string;
  description?: string;
}): AmazonFinanceTransaction {
  return {
    transactionType: "ShippingService",
    transactionStatus: options.status,
    description: options.description ?? "LabmanLabelPurchase",
    postedDate: "2026-12-24T12:22:43Z",
    totalAmount: { currencyAmount: options.amount, currencyCode: "GBP" },
    relatedIdentifiers: [
      {
        relatedIdentifierName: "ORDER_ID",
        relatedIdentifierValue: options.orderId ?? ORDER_ID,
      },
    ],
  };
}

function baseRow(
  overrides: Partial<AmazonOrderFinancialsRow> = {},
): AmazonOrderFinancialsRow {
  return {
    shopifyId: 3443,
    orderNumber: "#3443",
    createdAt: "2026-12-22T14:00:00.000Z",
    tags: "Amazon-GB",
    amazonOrderId: ORDER_ID,
    revenue: 9.9,
    refundAmount: 0,
    productCost: 2,
    productCostManual: false,
    shippingLabelCost: 2.58,
    shippingLabelGid: null,
    cancelledAt: null,
    financialStatus: "paid",
    fulfillmentStatus: "fulfilled",
    trackingNumbers: [],
    shipmentStatus: null,
    amazonFeesActual: null,
    amazonAdsFeeActual: null,
    amazonFeesSyncedAt: null,
    amazonFeesDeferred: null,
    amazonAdsFeeDeferred: null,
    amazonFeeStatus: null,
    amazonFeesDeferredSyncedAt: null,
    amazonLabelCost: null,
    amazonLabelStatus: null,
    amazonLabelSyncedAt: null,
    amazonPostageSource: null,
    amazonFba: null,
    amazonReturnLabelCost: null,
    amazonReturnLabelStatus: null,
    cost: null,
    profit: null,
    ...overrides,
  };
}

function qbOrder(overrides: Partial<SourceOrder> = {}): SourceOrder {
  return {
    shopifyId: 3443,
    orderNumber: "#3443",
    createdAt: "2026-12-22T14:00:00.000Z",
    cancelledAt: null,
    financialStatus: "paid",
    ebayOrderId: null,
    amazonOrderId: ORDER_ID,
    temuOrderId: null,
    currency: "GBP",
    revenue: 9.9,
    refundAmount: 0,
    subtotal: 9.9,
    tax: 1.65,
    shippingCharged: 0,
    shippingLabelCost: 2.58,
    ebayFeesActual: null,
    ebayAdsFeeActual: null,
    amazonFeesActual: 1.58,
    amazonAdsFeeActual: 0,
    ...overrides,
  };
}

function testDeferredOnly() {
  const snapshot = snapshotAmazonOrderFinancials(ORDER_ID, [
    shipment({ status: "DEFERRED" }),
  ]);
  assert.equal(snapshot.feeStatus, "deferred");
  assert.equal(snapshot.deferredFees, 1.58);
  assert.equal(snapshot.releasedFees, null);

  const applied = applyAmazonFinancialsToOrder(baseRow(), snapshot, SYNCED_AT);
  assert.equal(applied.amazonFeesActual, null);
  assert.equal(applied.amazonFeesDeferred, 1.58);
  assert.equal(applied.amazonFeeStatus, "deferred");

  const fee = computePlatformFee(
    9.9,
    "Amazon-GB",
    null,
    null,
    null,
    null,
    applied.amazonFeesActual,
    null,
    null,
    applied.amazonFeesDeferred,
    applied.createdAt,
  );
  assert.equal(fee, 1.58);

  const financials = computeOrderFinancials({
    revenue: 9.9,
    refundAmount: 0,
    productCost: 2,
    shippingLabelCost: applied.shippingLabelCost,
    shippingLabelGid: applied.shippingLabelGid,
    fulfillmentStatus: applied.fulfillmentStatus,
    cancelledAt: applied.cancelledAt,
    financialStatus: applied.financialStatus,
    trackingNumbers: applied.trackingNumbers,
    shipmentStatus: applied.shipmentStatus,
    tags: "Amazon-GB",
    createdAt: applied.createdAt,
    amazonFeesActual: applied.amazonFeesActual,
    amazonFeesDeferred: applied.amazonFeesDeferred,
    amazonLabelCost: applied.amazonLabelCost,
    amazonLabelStatus: applied.amazonLabelStatus,
    amazonPostageSource: applied.amazonPostageSource,
    amazonFba: applied.amazonFba,
    ebayFeeRate: null,
    ebayAdsFeeRate: null,
    ebayFeesActual: null,
    ebayAdsFeeActual: null,
  });
  assert.equal(financials.platformFee, 1.58);
  assert.ok(financials.profit != null);

  const journal = mapOrderToJournal(
    qbOrder({ amazonFeesActual: null, amazonAdsFeeActual: null }),
  );
  assert.equal(journal?.status, "held");
  assert.ok(
    journal?.holdReasons.some((reason) =>
      reason.includes("amazon fee amount is missing"),
    ),
  );
}

function testDeferredThenReleased() {
  const deferred = snapshotAmazonOrderFinancials(ORDER_ID, [
    shipment({ status: "DEFERRED" }),
  ]);
  const afterDeferred = applyAmazonFinancialsToOrder(
    baseRow(),
    deferred,
    SYNCED_AT,
  );
  const released = snapshotAmazonOrderFinancials(ORDER_ID, [
    shipment({ status: "DEFERRED" }),
    shipment({ status: "RELEASED", postedDate: "2026-12-28T10:00:00Z" }),
  ]);
  assert.equal(released.feeStatus, "released");
  assert.equal(released.releasedFees, 1.58);
  assert.equal(released.deferredFees, null);

  const afterReleased = applyAmazonFinancialsToOrder(
    afterDeferred,
    released,
    SYNCED_AT,
  );
  assert.equal(afterReleased.amazonFeesActual, 1.58);
  assert.equal(afterReleased.amazonFeesDeferred, null);
  assert.equal(afterReleased.amazonFeeStatus, "released");

  const fee = computePlatformFee(
    9.9,
    "Amazon-GB",
    null,
    null,
    null,
    null,
    afterReleased.amazonFeesActual,
    null,
    null,
    afterReleased.amazonFeesDeferred,
    afterReleased.createdAt,
  );
  assert.equal(fee, 1.58);
}

function testReleasedAndDeferredReleasedCountedOnce() {
  const snapshot = snapshotAmazonOrderFinancials(ORDER_ID, [
    shipment({ status: "DEFERRED_RELEASED", postedDate: "2026-12-27T10:00:00Z" }),
    shipment({ status: "RELEASED", postedDate: "2026-12-28T10:00:00Z" }),
  ]);
  assert.equal(snapshot.releasedFees, 1.58);
  assert.equal(snapshot.feeStatus, "released");
}

function testLabelReplacesStandardPostage() {
  const snapshot = snapshotAmazonOrderFinancials(ORDER_ID, [
    shipment({ status: "DEFERRED" }),
    label({ status: "RELEASED", amount: -3.07 }),
  ]);
  assert.equal(snapshot.labelCost, 3.07);
  assert.equal(snapshot.labelStatus, "released");
  const applied = applyAmazonFinancialsToOrder(baseRow(), snapshot, SYNCED_AT);
  assert.equal(applied.shippingLabelCost, 3.07);
  assert.equal(applied.amazonPostageSource, "amazon_label");
  assert.notEqual(applied.shippingLabelCost, 2.58);
}

function testLabelRefundSubtracted() {
  const snapshot = snapshotAmazonOrderFinancials(ORDER_ID, [
    label({ status: "RELEASED", amount: -3.07 }),
    label({
      status: "RELEASED",
      amount: 0.5,
      description: "LabmanLabelRefund",
    }),
  ]);
  assert.equal(snapshot.labelCost, 2.57);
}

function testFbaPostageZero() {
  const snapshot = snapshotAmazonOrderFinancials("026-6010394-7586731", [
    shipment({
      status: "DEFERRED",
      orderId: "026-6010394-7586731",
      commission: 1.16,
      commissionVat: 0.23,
      digital: 0.15,
      fba: 5.93,
    }),
  ]);
  assert.equal(snapshot.fba, true);
  assert.equal(snapshot.deferredFees, 7.47);
  const applied = applyAmazonFinancialsToOrder(
    baseRow({
      amazonOrderId: "026-6010394-7586731",
      shippingLabelCost: 2.58,
    }),
    snapshot,
    SYNCED_AT,
  );
  assert.equal(applied.amazonFba, true);
  assert.equal(applied.shippingLabelCost, 0);
  assert.equal(applied.amazonPostageSource, "fba");
  const financials = computeOrderFinancials({
    revenue: 8.98,
    refundAmount: 0,
    productCost: 2,
    shippingLabelCost: applied.shippingLabelCost,
    fulfillmentStatus: applied.fulfillmentStatus,
    tags: "Amazon-GB",
    createdAt: applied.createdAt,
    amazonFeesActual: applied.amazonFeesActual,
    amazonFeesDeferred: applied.amazonFeesDeferred,
    amazonFba: true,
    amazonPostageSource: "fba",
    ebayFeeRate: null,
    ebayAdsFeeRate: null,
    ebayFeesActual: null,
    ebayAdsFeeActual: null,
  });
  assert.equal(financials.platformFee, 7.47);
  assert.notEqual(applied.shippingLabelCost, 2.58);
}

function testNoAmazonData() {
  const snapshot = snapshotAmazonOrderFinancials(ORDER_ID, []);
  const applied = applyAmazonFinancialsToOrder(
    baseRow({ fulfillmentStatus: null }),
    snapshot,
    SYNCED_AT,
  );
  assert.equal(applied.amazonFeesActual, null);
  assert.equal(applied.amazonFeesDeferred, null);
  assert.equal(applied.shippingLabelCost, null);
  assert.equal(applied.amazonPostageSource, "none");
  assert.notEqual(applied.shippingLabelCost, 2.58);

  const fee = computePlatformFee(
    11.78,
    "Amazon-GB",
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    "2026-12-22T14:00:00.000Z",
  );
  assert.equal(fee, null);
  assert.notEqual(fee, 11.78 * 0.185);

  const financials = computeOrderFinancials({
    revenue: 11.78,
    refundAmount: 0,
    productCost: 2,
    shippingLabelCost: 2.58,
    fulfillmentStatus: "fulfilled",
    tags: "Amazon-GB",
    createdAt: "2026-12-22T14:00:00.000Z",
    amazonFeesActual: null,
    amazonFeesDeferred: null,
    ebayFeeRate: null,
    ebayAdsFeeRate: null,
    ebayFeesActual: null,
    ebayAdsFeeActual: null,
  });
  assert.equal(financials.platformFee, null);
  assert.equal(financials.cost, null);
  assert.equal(financials.profit, null);
}

function testFlatPostageThenAmazonLabel() {
  const noLabel = snapshotAmazonOrderFinancials(ORDER_ID, [
    shipment({ status: "DEFERRED" }),
  ]);
  const flat = applyAmazonFinancialsToOrder(baseRow(), noLabel, SYNCED_AT);
  assert.equal(flat.shippingLabelCost, 2.69);
  assert.equal(flat.amazonPostageSource, "flat_2_69");
  assert.notEqual(flat.shippingLabelCost, 2.58);

  const withLabel = snapshotAmazonOrderFinancials(ORDER_ID, [
    shipment({ status: "DEFERRED" }),
    label({ status: "RELEASED", amount: -3.07 }),
  ]);
  const replaced = applyAmazonFinancialsToOrder(flat, withLabel, SYNCED_AT);
  assert.equal(replaced.shippingLabelCost, 3.07);
  assert.equal(replaced.amazonPostageSource, "amazon_label");
}

function testBlankWhenNotDispatchedOrCancelled() {
  const snapshot = snapshotAmazonOrderFinancials(ORDER_ID, [
    shipment({ status: "DEFERRED" }),
  ]);
  const undispatched = applyAmazonFinancialsToOrder(
    baseRow({ fulfillmentStatus: null, trackingNumbers: [] }),
    snapshot,
    SYNCED_AT,
  );
  assert.equal(undispatched.shippingLabelCost, null);
  assert.equal(undispatched.amazonPostageSource, "none");

  const cancelled = applyAmazonFinancialsToOrder(
    baseRow({
      fulfillmentStatus: null,
      cancelledAt: "2026-12-23T10:00:00.000Z",
      financialStatus: "voided",
    }),
    snapshot,
    SYNCED_AT,
  );
  assert.equal(cancelled.shippingLabelCost, null);
  assert.equal(cancelled.amazonPostageSource, "none");
}

function testKeptShopifyAndManualPostage() {
  const snapshot = snapshotAmazonOrderFinancials(ORDER_ID, [
    shipment({ status: "RELEASED" }),
  ]);
  const shopify = applyAmazonFinancialsToOrder(
    baseRow({
      shippingLabelGid: "gid://shopify/ShippingLabel/1",
      shippingLabelCost: 3.4,
    }),
    snapshot,
    SYNCED_AT,
  );
  assert.equal(shopify.shippingLabelCost, 3.4);
  assert.equal(shopify.amazonPostageSource, "shopify_label");

  const manual = applyAmazonFinancialsToOrder(
    baseRow({
      shippingLabelCost: 2.95,
      amazonPostageSource: "manual",
    }),
    snapshot,
    SYNCED_AT,
  );
  assert.equal(manual.shippingLabelCost, 2.95);
  assert.equal(manual.amazonPostageSource, "manual");
}

function testQuickbooksIgnoresDeferred() {
  const deferredFee = mapOrderToJournal(
    qbOrder({ amazonFeesActual: null, amazonAdsFeeActual: null }),
  );
  assert.equal(deferredFee?.status, "held");

  const deferredLabel = mapOrderToJournal(
    qbOrder({
      amazonFeesActual: 1.58,
      amazonLabelStatus: "deferred",
      shippingLabelCost: 2.58,
    }),
  );
  assert.equal(deferredLabel?.status, "held");
  assert.ok(
    deferredLabel?.holdReasons.some((reason) =>
      reason.includes("deferred"),
    ),
  );
}

function testDuplicateAmazonOrderNotPostedTwice() {
  const first = mapOrderToJournal(
    qbOrder({ shopifyId: 3464, orderNumber: "#3464" }),
  );
  const second = mapOrderToJournal(
    qbOrder({ shopifyId: 3465, orderNumber: "#3465" }),
  );
  assert.ok(first && second);
  const held = holdDuplicateAmazonOrderJournals([
    first as OrderJournalDraft,
    second as OrderJournalDraft,
  ]);
  const ready = held.filter((draft) => draft.status === "ready");
  const extras = held.filter((draft) => draft.status === "held");
  assert.equal(ready.length, 1);
  assert.equal(extras.length, 1);
  assert.equal(ready[0]?.shopifyId, 3464);
  assert.ok(
    extras[0]?.holdReasons.some((reason) => reason.includes("not posted twice")),
  );
}

function testDigitalServicesFeeIncluded() {
  const snapshot = snapshotAmazonOrderFinancials(ORDER_ID, [
    shipment({ status: "RELEASED", digital: 0.03 }),
  ]);
  assert.equal(snapshot.releasedFees, 1.58);
}

function testShippingHbIncludedOnce() {
  const snapshot = snapshotAmazonOrderFinancials(ORDER_ID, [
    shipment({
      status: "RELEASED",
      commission: 1.29,
      commissionVat: 0.26,
      digital: 0.03,
      shippingHb: 0.26,
      shippingHbVat: 0.05,
    }),
  ]);
  assert.equal(snapshot.releasedFees, 1.89);
  assert.notEqual(snapshot.releasedFees, 1.58);
  assert.notEqual(snapshot.releasedFees, 2.2);
}

function testReturnOnlyFallsBackToFlatPostage() {
  const snapshot = snapshotAmazonOrderFinancials(ORDER_ID, [
    shipment({ status: "RELEASED" }),
    label({
      status: "RELEASED",
      amount: -2.79,
      description: "LabmanLabelReturn",
    }),
  ]);
  assert.equal(snapshot.labelCost, null);
  assert.equal(snapshot.returnLabelCost, 2.79);
  const applied = applyAmazonFinancialsToOrder(baseRow(), snapshot, SYNCED_AT);
  assert.equal(applied.shippingLabelCost, 2.69);
  assert.equal(applied.amazonPostageSource, "flat_2_69");
  assert.equal(applied.amazonReturnLabelCost, 2.79);
  assert.notEqual(applied.shippingLabelCost, 2.79);

  const financials = computeOrderFinancials({
    revenue: 9.9,
    refundAmount: 0,
    productCost: 2,
    shippingLabelCost: applied.shippingLabelCost,
    fulfillmentStatus: applied.fulfillmentStatus,
    tags: "Amazon-GB",
    createdAt: applied.createdAt,
    amazonFeesActual: applied.amazonFeesActual,
    amazonReturnLabelCost: applied.amazonReturnLabelCost,
    ebayFeeRate: null,
    ebayAdsFeeRate: null,
    ebayFeesActual: null,
    ebayAdsFeeActual: null,
  });
  const withoutReturn = computeOrderFinancials({
    revenue: 9.9,
    refundAmount: 0,
    productCost: 2,
    shippingLabelCost: applied.shippingLabelCost,
    fulfillmentStatus: applied.fulfillmentStatus,
    tags: "Amazon-GB",
    createdAt: applied.createdAt,
    amazonFeesActual: applied.amazonFeesActual,
    amazonReturnLabelCost: null,
    ebayFeeRate: null,
    ebayAdsFeeRate: null,
    ebayFeesActual: null,
    ebayAdsFeeActual: null,
  });
  assert.equal(
    financials.cost,
    Number(((withoutReturn.cost ?? 0) + 2.79).toFixed(2)),
  );
}

function testOutboundAndReturnLabelsStaySeparate() {
  const snapshot = snapshotAmazonOrderFinancials(ORDER_ID, [
    shipment({ status: "RELEASED" }),
    label({ status: "RELEASED", amount: -2.46 }),
    label({
      status: "RELEASED",
      amount: -2.73,
      description: "LabmanLabelReturn",
    }),
  ]);
  assert.equal(snapshot.labelCost, 2.46);
  assert.equal(snapshot.returnLabelCost, 2.73);
  const applied = applyAmazonFinancialsToOrder(baseRow(), snapshot, SYNCED_AT);
  assert.equal(applied.shippingLabelCost, 2.46);
  assert.equal(applied.amazonPostageSource, "amazon_label");
  assert.equal(applied.amazonReturnLabelCost, 2.73);
  assert.notEqual(applied.shippingLabelCost, 5.19);

  const journal = mapOrderToJournal(
    qbOrder({
      amazonFeesActual: 1.58,
      shippingLabelCost: applied.shippingLabelCost,
      amazonLabelStatus: "released",
    }),
  );
  assert.equal(journal?.postage, 2.46);
}

function storedFromRow(row: AmazonOrderFinancialsRow): StoredOrder {
  return {
    shopifyId: row.shopifyId,
    orderNumber: row.orderNumber,
    createdAt: row.createdAt,
    cancelledAt: row.cancelledAt,
    financialStatus: row.financialStatus,
    fulfillmentStatus: row.fulfillmentStatus,
    tags: row.tags,
    buyerName: null,
    ebayUsername: null,
    ebayOrderId: null,
    amazonOrderId: row.amazonOrderId,
    temuOrderId: null,
    amazonDeliverByAt: null,
    ebayDeliverByAt: null,
    shippingAddress: null,
    latitude: null,
    longitude: null,
    geocodeRegion: null,
    geocodedAt: null,
    currency: "GBP",
    revenue: row.revenue,
    refundAmount: row.refundAmount,
    refundedAt: null,
    subtotal: row.revenue,
    tax: 0,
    shippingCharged: 0,
    shippingLabelCost: row.shippingLabelCost,
    shippingLabelGid: row.shippingLabelGid,
    ebayFeeRate: null,
    ebayAdsFeeRate: null,
    ebayFeesActual: null,
    ebayAdsFeeActual: null,
    ebayFeesSyncedAt: null,
    amazonFeesActual: row.amazonFeesActual,
    amazonAdsFeeActual: row.amazonAdsFeeActual,
    amazonFeesSyncedAt: row.amazonFeesSyncedAt,
    amazonFeesDeferred: row.amazonFeesDeferred,
    amazonAdsFeeDeferred: row.amazonAdsFeeDeferred,
    amazonFeeStatus: row.amazonFeeStatus,
    amazonFeesDeferredSyncedAt: row.amazonFeesDeferredSyncedAt,
    amazonLabelCost: row.amazonLabelCost,
    amazonLabelStatus: row.amazonLabelStatus,
    amazonLabelSyncedAt: row.amazonLabelSyncedAt,
    amazonPostageSource: row.amazonPostageSource,
    amazonFba: row.amazonFba,
    amazonReturnLabelCost: row.amazonReturnLabelCost,
    amazonReturnLabelStatus: row.amazonReturnLabelStatus,
    temuFeesActual: null,
    temuAdjustmentActual: null,
    temuFeesSyncedAt: null,
    productCost: row.productCost,
    productCostManual: row.productCostManual,
    shippingService: null,
    shippingCarrier: null,
    trackingNumbers: row.trackingNumbers,
    trackingUrl: null,
    shipmentStatus: row.shipmentStatus,
    deliveredAt: null,
    itemCount: 1,
    cost: row.cost,
    profit: row.profit,
    platformFee: null,
    lineItems: [
      {
        id: 1,
        title: "Test item",
        quantity: 1,
        sku: "TEST-SKU",
        temuSku: null,
        price: row.revenue,
        productId: null,
        variantId: null,
        imageUrl: null,
        unitCost: 2,
      },
    ],
  };
}

function assertPreCutoffUnchanged(options: {
  postage: number | null;
  fee: number | null;
}) {
  const createdAt = "2026-06-26T22:59:59.000Z";
  const revenue = 10;
  const productCost = 2;
  const expectedFee = options.fee ?? revenue * 0.185;
  const expectedCost =
    options.postage == null
      ? null
      : Number((2.4 + options.postage + expectedFee).toFixed(2));
  const expectedProfit =
    expectedCost == null ? null : Number((revenue - expectedCost).toFixed(2));
  const row = baseRow({
    createdAt,
    revenue,
    productCost,
    shippingLabelCost: options.postage,
    amazonFeesActual: options.fee,
    amazonReturnLabelCost: 2.79,
    cost: expectedCost,
    profit: expectedProfit,
  });
  const snapshot = snapshotAmazonOrderFinancials(ORDER_ID, [
    shipment({ status: "RELEASED", shippingHb: 0.26, shippingHbVat: 0.05 }),
    label({ status: "RELEASED", amount: -3.07 }),
    label({
      status: "RELEASED",
      amount: -2.79,
      description: "LabmanLabelReturn",
    }),
  ]);
  const applied = applyAmazonFinancialsToOrder(row, snapshot, SYNCED_AT);
  assert.equal(applied.changed, false);
  assert.equal(applied.amazonFeesActual, options.fee);
  assert.equal(applied.shippingLabelCost, options.postage);
  assert.equal(applied.amazonReturnLabelCost, 2.79);
  assert.equal(applied.cost, expectedCost);
  assert.equal(applied.profit, expectedProfit);

  const stored = storedFromRow(row);
  const recalculated = withComputedFinancials(stored);
  assert.equal(Number((recalculated.platformFee ?? 0).toFixed(4)), Number(expectedFee.toFixed(4)));
  assert.equal(recalculated.shippingLabelCost, options.postage);
  if (expectedCost == null) {
    assert.equal(recalculated.cost, null);
    assert.equal(recalculated.profit, null);
  } else {
    assert.equal(Number((recalculated.cost ?? 0).toFixed(2)), expectedCost);
    assert.equal(Number((recalculated.profit ?? 0).toFixed(2)), expectedProfit);
  }

  const catalog = buildProductCatalog([{ sku: "TEST-SKU", unitCost: 2 }]);
  const postageCatalog = buildPostageCatalog([
    { sku: "TEST-SKU", defaultPostage: 2.58 },
  ]);
  const saved = withComputedFinancials(
    applyCatalogToOrder(stored, catalog, postageCatalog),
  );
  assert.equal(saved.shippingLabelCost, options.postage);
  assert.equal(Number((saved.platformFee ?? 0).toFixed(4)), Number(expectedFee.toFixed(4)));
  if (expectedProfit == null) {
    assert.equal(saved.profit, null);
  } else {
    assert.equal(Number((saved.profit ?? 0).toFixed(2)), expectedProfit);
  }

  const fill = planOrderFill({
    order: {
      shopifyId: row.shopifyId,
      createdAt,
      cancelledAt: null,
      financialStatus: "paid",
      tags: "Amazon-GB",
      productCost: null,
      productCostManual: false,
      shippingLabelCost: options.postage,
      revenue,
      refundAmount: 0,
      ebayFeeRate: null,
      ebayAdsFeeRate: null,
      ebayFeesActual: null,
      ebayAdsFeeActual: null,
      amazonFeesActual: options.fee,
      temuFeesActual: null,
      temuAdjustmentActual: null,
      ebayOrderId: null,
      lineItems: [
        {
          shopifyOrderId: row.shopifyId,
          title: "Test item",
          quantity: 1,
          sku: "TEST-SKU",
          temuSku: null,
        },
      ],
    },
    catalog,
    productSku: "TEST-SKU",
    index: new Map([["TEST-SKU", "TEST-SKU"]]),
  });
  assert.equal(fill.action, "skip");
  const missingCostsView = withComputedFinancials(stored);
  assert.equal(missingCostsView.shippingLabelCost, options.postage);
  assert.equal(
    Number((missingCostsView.platformFee ?? 0).toFixed(4)),
    Number(expectedFee.toFixed(4)),
  );

  const journal = mapOrderToJournal(
    qbOrder({
      createdAt,
      amazonFeesActual: options.fee,
      shippingLabelCost: options.postage,
      amazonFba: true,
      amazonLabelStatus: "deferred",
    }),
  );
  if (options.fee == null) {
    assert.equal(journal?.status, "held");
  } else {
    assert.equal(journal?.fees, options.fee);
  }
  assert.equal(journal?.postage, options.postage);
  assert.ok(
    !(journal?.holdReasons ?? []).some((reason) => reason.includes("deferred")),
  );
}

function testPreCutoffOrdersStayUnchanged() {
  assert.equal(isAmazonFeesPostageInScope("2026-06-26T22:59:59.000Z"), false);
  assertPreCutoffUnchanged({ postage: 2.58, fee: 1.58 });
  assertPreCutoffUnchanged({ postage: 2.24, fee: 1.58 });
  assertPreCutoffUnchanged({ postage: 2.58, fee: null });
}

function testCutoffInstantIsInScope() {
  assert.equal(isAmazonFeesPostageInScope(AMAZON_FEES_POSTAGE_CUTOFF), true);
  const applied = applyAmazonFinancialsToOrder(
    baseRow({ createdAt: AMAZON_FEES_POSTAGE_CUTOFF }),
    snapshotAmazonOrderFinancials(ORDER_ID, [shipment({ status: "RELEASED" })]),
    SYNCED_AT,
  );
  assert.equal(applied.changed, true);
  assert.equal(applied.amazonFeesActual, 1.58);
  assert.equal(applied.shippingLabelCost, 2.69);
}

function testFullyReversedOutboundLabelUsesFlatPostage() {
  const snapshot = snapshotAmazonOrderFinancials(ORDER_ID, [
    shipment({ status: "RELEASED" }),
    label({ status: "RELEASED", amount: -3.07 }),
    label({
      status: "RELEASED",
      amount: 3.07,
      description: "LabmanLabelRefund",
    }),
  ]);
  assert.equal(snapshot.labelCost, null);
  const applied = applyAmazonFinancialsToOrder(baseRow(), snapshot, SYNCED_AT);
  assert.equal(applied.shippingLabelCost, 2.69);
  assert.equal(applied.amazonPostageSource, "flat_2_69");
}

function testSaved224BecomesFlatPostage() {
  const applied = applyAmazonFinancialsToOrder(
    baseRow({ shippingLabelCost: 2.24 }),
    snapshotAmazonOrderFinancials(ORDER_ID, [shipment({ status: "RELEASED" })]),
    SYNCED_AT,
  );
  assert.equal(applied.shippingLabelCost, 2.69);
  assert.equal(applied.amazonPostageSource, "flat_2_69");
}

function main() {
  testDeferredOnly();
  testDeferredThenReleased();
  testReleasedAndDeferredReleasedCountedOnce();
  testLabelReplacesStandardPostage();
  testLabelRefundSubtracted();
  testFbaPostageZero();
  testNoAmazonData();
  testFlatPostageThenAmazonLabel();
  testBlankWhenNotDispatchedOrCancelled();
  testKeptShopifyAndManualPostage();
  testQuickbooksIgnoresDeferred();
  testDuplicateAmazonOrderNotPostedTwice();
  testDigitalServicesFeeIncluded();
  testShippingHbIncludedOnce();
  testReturnOnlyFallsBackToFlatPostage();
  testOutboundAndReturnLabelsStaySeparate();
  testPreCutoffOrdersStayUnchanged();
  testCutoffInstantIsInScope();
  testFullyReversedOutboundLabelUsesFlatPostage();
  testSaved224BecomesFlatPostage();
  console.log("amazon fees and postage tests passed");
}

main();
