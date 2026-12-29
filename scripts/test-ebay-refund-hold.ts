import assert from "node:assert/strict";

import { EBAY_REFUND_REVERSAL_HOLD_ORDER_IDS } from "../src/lib/pipeline/hold-rules";
import {
  mapOrderToJournal,
  type SourceOrder,
} from "../src/lib/quickbooks/order-mapper";

function ebayOrder(overrides: Partial<SourceOrder> = {}): SourceOrder {
  return {
    shopifyId: 1,
    orderNumber: "#TEST",
    createdAt: "2026-08-21T17:45:45+00:00",
    cancelledAt: null,
    financialStatus: "refunded",
    ebayOrderId: "03-15613-05842",
    amazonOrderId: null,
    temuOrderId: null,
    currency: "GBP",
    revenue: 4.4,
    refundAmount: 4.4,
    subtotal: 4.4,
    tax: 0,
    shippingCharged: 0,
    shippingLabelCost: 1.55,
    ebayFeesActual: 1.49,
    ebayAdsFeeActual: 0.42,
    ...overrides,
  };
}

const results: Array<{ name: string; ok: boolean; error?: string }> = [];
let failed = 0;

function test(name: string, run: () => void) {
  try {
    run();
    results.push({ name, ok: true });
  } catch (error) {
    failed += 1;
    results.push({
      name,
      ok: false,
      error: error instanceof Error ? error.message : "Test failed.",
    });
  }
}

test("held eBay refund reversals match on eBay order ID", () => {
  assert.equal(EBAY_REFUND_REVERSAL_HOLD_ORDER_IDS.size, 10);
  for (const ebayOrderId of EBAY_REFUND_REVERSAL_HOLD_ORDER_IDS) {
    const draft = mapOrderToJournal(
      ebayOrder({
        ebayOrderId,
        orderNumber: "#2436",
      }),
      { alreadyPostedSale: true },
    );
    assert.ok(draft);
    assert.equal(draft.entryKind, "reversal");
    assert.equal(draft.status, "held");
    assert.match(
      draft.holdReasons.join(" "),
      /posted net of a refund.*manual review/,
    );
  }
});

test("other eBay refund reversals still post", () => {
  const draft = mapOrderToJournal(ebayOrder(), { alreadyPostedSale: true });
  assert.ok(draft);
  assert.equal(draft.entryKind, "reversal");
  assert.equal(draft.status, "reversal");
  assert.equal(draft.holdReasons.length, 0);
});

test("held orders still map a normal sale when not refunded", () => {
  const draft = mapOrderToJournal(
    ebayOrder({
      ebayOrderId: "27-15099-28858",
      financialStatus: "paid",
      refundAmount: 0,
    }),
  );
  assert.ok(draft);
  assert.equal(draft.entryKind, "sale");
  assert.equal(draft.status, "ready");
});

console.log(
  JSON.stringify(
    {
      ok: failed === 0,
      passed: results.filter((result) => result.ok).length,
      failed,
      results,
    },
    null,
    2,
  ),
);
if (failed > 0) process.exit(1);
