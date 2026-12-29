import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

import { computeOrderFinancials } from "../src/lib/orders/financials";
import { roundMoney } from "../src/lib/quickbooks/money";
import { indexTemuLabelSignedTotals } from "../src/lib/temu/attach-profit-inputs";
import { postageByOrderFromReportLabels } from "../src/lib/temu/label-postage";
import { resolveTemuProfitPostage } from "../src/lib/temu/profit-postage";
import { parseTemuReportsCsv } from "../src/lib/temu/settlement-report-csv";

const AFTER_CUTOFF = "2026-10-19T07:30:55+00:00";

function temuBase(
  overrides: Record<string, unknown> = {},
): Parameters<typeof computeOrderFinancials>[0] {
  return {
    revenue: 8.93,
    refundAmount: 0,
    productCost: 1.99,
    shippingLabelCost: 2.16,
    tags: "Temu",
    createdAt: AFTER_CUTOFF,
    orderNumber: "#2848",
    temuOrderId: "PO-210-15143252552310010",
    temuFeesActual: 0.57,
    temuAdjustmentActual: 0,
    temuSettledAt: "2026-10-29T00:00:00.000Z",
    temuSettlementPaymentExists: true,
    temuPayoutActual: 8.36,
    temuRefundActual: 0,
    temuSettlementRefund: 0,
    temuLabelSignedTotals: [-2.59, 0.07],
    ebayFeeRate: null,
    ebayAdsFeeRate: null,
    ebayFeesActual: null,
    ebayAdsFeeActual: null,
    ...overrides,
  };
}

function testNormalSettled2848() {
  const postage = resolveTemuProfitPostage(temuBase());
  assert.equal(postage.postageGross, 2.52);
  const financials = computeOrderFinancials(temuBase());
  const expectedCost = roundMoney(1.99 * 1.2 + 2.52);
  const expectedProfit = roundMoney(8.36 - expectedCost);
  assert.equal(financials.cost, expectedCost);
  assert.equal(financials.profit, expectedProfit);
  assert.equal(financials.platformFee, 0.57);
  // Fee is already inside the 8.36 payout, so it is not deducted again.
  assert.notEqual(
    financials.profit,
    roundMoney(8.36 - expectedCost - 0.57),
  );
}

function testPartialAndFullRefund() {
  const partial = computeOrderFinancials(
    temuBase({
      temuSettlementRefund: 2,
      temuRefundActual: 2,
      refundAmount: 2,
    }),
  );
  const cost = roundMoney(1.99 * 1.2 + 2.52);
  assert.equal(partial.cost, cost);
  assert.equal(partial.profit, roundMoney(8.36 - 2 - cost));

  const full = computeOrderFinancials(
    temuBase({
      temuSettlementRefund: 8.36,
      temuRefundActual: 8.36,
      refundAmount: 8.93,
    }),
  );
  assert.equal(full.cost, cost);
  assert.equal(full.profit, roundMoney(0 - cost));
}

function testThirdPartyAnd2127() {
  const thirdParty = resolveTemuProfitPostage(
    temuBase({
      orderNumber: "#3001",
      temuOrderId: "PO-210-THIRDPARTY",
      temuLabelSignedTotals: null,
      shippingLabelCost: 2.24,
    }),
  );
  assert.equal(thirdParty.postageGross, 2.69);
  assert.equal(thirdParty.source, "third_party_flat");

  const override = resolveTemuProfitPostage(
    temuBase({
      orderNumber: "#2127",
      temuOrderId: "PO-210-21747296922230457",
      temuLabelSignedTotals: null,
      shippingLabelCost: 2.15,
    }),
  );
  assert.equal(override.postageGross, 2.58);
  assert.equal(override.source, "temu_label_off_balance");

  const thirdPartyFinancials = computeOrderFinancials(
    temuBase({
      orderNumber: "#3001",
      temuOrderId: "PO-210-THIRDPARTY",
      temuLabelSignedTotals: null,
    }),
  );
  assert.equal(
    thirdPartyFinancials.cost,
    roundMoney(1.99 * 1.2 + 2.69),
  );
}

function test3073MissingProductCost() {
  const postage = resolveTemuProfitPostage({
    createdAt: AFTER_CUTOFF,
    orderNumber: "#3073",
    tags: "Temu",
    shippingLabelCost: 2.71,
    temuSettledAt: null,
    temuSettlementPaymentExists: false,
    temuLabelSignedTotals: null,
  });
  assert.equal(postage.postageGross, 2.71);
  assert.equal(postage.source, "stored_already_inclusive");

  const financials = computeOrderFinancials(
    temuBase({
      orderNumber: "#3073",
      productCost: null,
      shippingLabelCost: 2.71,
      temuSettledAt: null,
      temuSettlementPaymentExists: false,
      temuPayoutActual: null,
      temuLabelSignedTotals: null,
    }),
  );
  assert.equal(financials.cost, null);
  assert.equal(financials.profit, null);
}

function testUnsettledAddsVat() {
  const postage = resolveTemuProfitPostage({
    createdAt: AFTER_CUTOFF,
    orderNumber: "#3999",
    tags: "Temu",
    shippingLabelCost: 2.16,
    temuSettledAt: null,
    temuSettlementPaymentExists: false,
    temuLabelSignedTotals: null,
  });
  assert.equal(postage.postageGross, 2.59);
  assert.equal(postage.source, "stored_plus_vat");

  const financials = computeOrderFinancials(
    temuBase({
      orderNumber: "#3999",
      temuSettledAt: null,
      temuSettlementPaymentExists: false,
      temuPayoutActual: 8.36,
      temuLabelSignedTotals: null,
      shippingLabelCost: 2.16,
      revenue: 8.93,
      refundAmount: 0,
    }),
  );
  const expectedCost = roundMoney(1.99 * 1.2 + 2.59 + 0.57);
  assert.equal(financials.cost, expectedCost);
  assert.equal(financials.profit, roundMoney(8.93 - expectedCost));
}

function testCancelledKeepsPostage() {
  const financials = computeOrderFinancials(
    temuBase({
      cancelledAt: "2026-10-20T00:00:00.000Z",
      financialStatus: "cancelled",
    }),
  );
  assert.equal(financials.cost, roundMoney(1.99 * 1.2 + 2.52));
}

function testMissingProductCostBlank() {
  const financials = computeOrderFinancials(temuBase({ productCost: null }));
  assert.equal(financials.cost, null);
  assert.equal(financials.profit, null);
}

function testEbayAndAmazonUnchanged() {
  const ebay = computeOrderFinancials({
    revenue: 10,
    refundAmount: 0,
    productCost: 2,
    shippingLabelCost: 1.55,
    tags: "eBay-GB",
    createdAt: AFTER_CUTOFF,
    ebayFeeRate: null,
    ebayAdsFeeRate: null,
    ebayFeesActual: 1.91,
    ebayAdsFeeActual: 0.42,
    ebayOrderId: "03-00000-00000",
  });
  assert.equal(ebay.cost, 5.86);
  assert.equal(ebay.profit, 4.14);

  const amazon = computeOrderFinancials({
    revenue: 20,
    refundAmount: 0,
    productCost: 4,
    shippingLabelCost: 2.5,
    tags: "Amazon",
    createdAt: AFTER_CUTOFF,
    amazonFeesActual: 3.7,
    ebayFeeRate: null,
    ebayAdsFeeRate: null,
    ebayFeesActual: null,
    ebayAdsFeeActual: null,
  });
  assert.equal(amazon.cost, 4 * 1.2 + 2.5 + 3.7);
  assert.equal(amazon.profit, 20 - (4 * 1.2 + 2.5 + 3.7));
}

function testSharedLabelSplit() {
  const csv = readFileSync(
    path.join(process.cwd(), ".cursor", "temu-finance-report-2026.csv"),
    "utf8",
  );
  const postage = postageByOrderFromReportLabels(parseTemuReportsCsv(csv));
  const first = postage.get("PO-210-04775802819192220");
  const second = postage.get("PO-210-15770943253112220");
  assert.ok(first);
  assert.ok(second);
  assert.equal(first.postageGross, 1.71);
  assert.equal(second.postageGross, 1.71);
  assert.equal(roundMoney(first.postageGross + second.postageGross), 3.42);

  const commaRow = indexTemuLabelSignedTotals([
    {
      temu_order_id:
        "PO-210-04775802819192220,PO-210-15770943253112220",
      transaction_type: "Shipping label purchase",
      linked_by: "csv_order_id",
      total: -3.42,
      external_id: "H055BA0045188252",
    },
  ]);
  assert.deepEqual(commaRow.get("PO-210-04775802819192220"), [-1.71]);
  assert.deepEqual(commaRow.get("PO-210-15770943253112220"), [-1.71]);

  const duplicatedFull = indexTemuLabelSignedTotals([
    {
      temu_order_id: "PO-210-04775802819192220",
      transaction_type: "Shipping label purchase",
      linked_by: "csv_order_id",
      total: -3.42,
      external_id: "H055BA0045188252",
    },
    {
      temu_order_id: "PO-210-15770943253112220",
      transaction_type: "Shipping label purchase",
      linked_by: "csv_order_id",
      total: -3.42,
      external_id: "H055BA0045188252",
    },
  ]);
  assert.deepEqual(duplicatedFull.get("PO-210-04775802819192220"), [-1.71]);
  assert.deepEqual(duplicatedFull.get("PO-210-15770943253112220"), [-1.71]);

  const alreadySplit = indexTemuLabelSignedTotals([
    {
      temu_order_id: "PO-210-04775802819192220",
      transaction_type: "Shipping label purchase",
      linked_by: "csv_order_id",
      total: -1.71,
      external_id: "H055BA0045188252:PO-210-04775802819192220",
    },
    {
      temu_order_id: "PO-210-15770943253112220",
      transaction_type: "Shipping label purchase",
      linked_by: "csv_order_id",
      total: -1.71,
      external_id: "H055BA0045188252:PO-210-15770943253112220",
    },
  ]);
  assert.deepEqual(alreadySplit.get("PO-210-04775802819192220"), [-1.71]);
  assert.deepEqual(alreadySplit.get("PO-210-15770943253112220"), [-1.71]);
}

function testPreCutoffUnchanged() {
  const financials = computeOrderFinancials(
    temuBase({
      createdAt: "2026-06-20T12:00:00.000Z",
      shippingLabelCost: 2.16,
    }),
  );
  assert.equal(financials.cost, 1.99 * 1.2 + 2.16 + 0.57);
}

testNormalSettled2848();
testPartialAndFullRefund();
testThirdPartyAnd2127();
test3073MissingProductCost();
testUnsettledAddsVat();
testCancelledKeepsPostage();
testMissingProductCostBlank();
testEbayAndAmazonUnchanged();
testSharedLabelSplit();
testPreCutoffUnchanged();

console.log("test-temu-profit-fix: all assertions passed");
