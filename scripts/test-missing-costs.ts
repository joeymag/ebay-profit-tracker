import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

import { computeOrderFinancials } from "../src/lib/orders/financials";
import {
  buildMissingCostRows,
  findDuplicateSku,
  parseCostInput,
  planOrderFill,
  previewMissingCostSave,
  sortMissingCostRows,
  type MissingCostOrderInput,
  type MissingCostProductInput,
  type MissingCostRow,
} from "../src/lib/products/missing-costs";
import { buildProductCatalog } from "../src/lib/products/costs";
import { buildCatalogSkuIndex } from "../src/lib/products/missing-costs";

function product(
  overrides: Partial<MissingCostProductInput> & Pick<MissingCostProductInput, "sku">,
): MissingCostProductInput {
  return {
    title: overrides.title ?? overrides.sku,
    unitCost: overrides.unitCost ?? null,
    temuSku: overrides.temuSku ?? null,
    shopifyProductId: overrides.shopifyProductId ?? 1,
    supplierCode: overrides.supplierCode ?? null,
    ...overrides,
  };
}

function order(
  overrides: Partial<MissingCostOrderInput> &
    Pick<MissingCostOrderInput, "shopifyId">,
): MissingCostOrderInput {
  return {
    createdAt: "2026-12-01T12:00:00.000Z",
    cancelledAt: null,
    financialStatus: "paid",
    tags: "eBay-GB",
    productCost: null,
    productCostManual: false,
    shippingLabelCost: 1.55,
    revenue: 10,
    refundAmount: 0,
    ebayFeeRate: null,
    ebayAdsFeeRate: null,
    ebayFeesActual: 1.91,
    ebayAdsFeeActual: 0.42,
    amazonFeesActual: null,
    temuFeesActual: null,
    temuAdjustmentActual: null,
    ebayOrderId: "03-00000-00000",
    lineItems: [
      {
        shopifyOrderId: overrides.shopifyId,
        title: "Clip [PACK10]",
        quantity: 1,
        sku: "PACK10",
        temuSku: null,
      },
    ],
    ...overrides,
  };
}

function testOrderingSoldRecentlyFirst() {
  const now = new Date("2026-12-29T16:00:00.000Z");
  const rows = buildMissingCostRows({
    now,
    products: [
      product({ sku: "OLD", title: "Old unsold" }),
      product({ sku: "LOW", title: "Low seller" }),
      product({ sku: "HIGH", title: "High seller" }),
      product({ sku: "HASCOST", title: "Already costed", unitCost: 1.2 }),
    ],
    aliases: [],
    listings: [],
    ebayListingsLoaded: true,
    amazonListingsLoaded: true,
    orders: [
      order({
        shopifyId: 1,
        createdAt: "2026-12-20T12:00:00.000Z",
        lineItems: [
          {
            shopifyOrderId: 1,
            title: "High",
            quantity: 5,
            sku: "HIGH",
            temuSku: null,
          },
        ],
      }),
      order({
        shopifyId: 2,
        createdAt: "2026-12-21T12:00:00.000Z",
        lineItems: [
          {
            shopifyOrderId: 2,
            title: "Low",
            quantity: 2,
            sku: "LOW",
            temuSku: null,
          },
        ],
      }),
      order({
        shopifyId: 3,
        createdAt: "2026-08-01T12:00:00.000Z",
        lineItems: [
          {
            shopifyOrderId: 3,
            title: "Old",
            quantity: 20,
            sku: "OLD",
            temuSku: null,
          },
        ],
      }),
      order({
        shopifyId: 4,
        createdAt: "2026-12-22T12:00:00.000Z",
        cancelledAt: "2026-12-22T13:00:00.000Z",
        lineItems: [
          {
            shopifyOrderId: 4,
            title: "Low cancelled",
            quantity: 50,
            sku: "LOW",
            temuSku: null,
          },
        ],
      }),
    ],
  });

  assert.deepEqual(
    rows.map((row) => row.sku),
    ["HIGH", "LOW", "OLD"],
  );
  assert.equal(rows[0]?.unitsSold90d, 5);
  assert.equal(rows[1]?.unitsSold90d, 2);
  assert.equal(rows[2]?.unitsSold90d, 0);
  assert.equal(rows[2]?.soldRecently, false);
}

function testBracketAndTemuAliasResolution() {
  const now = new Date("2026-12-29T16:00:00.000Z");
  const rows = buildMissingCostRows({
    now,
    products: [
      product({
        sku: "SHOP-1",
        title: "Shared Temu title",
        temuSku: "TEMU-AAA",
      }),
    ],
    aliases: [{ catalogSku: "SHOP-1", temuSku: "TEMU-BBB" }],
    listings: [],
    ebayListingsLoaded: false,
    amazonListingsLoaded: false,
    orders: [
      order({
        shopifyId: 10,
        tags: "Temu",
        createdAt: "2026-12-10T12:00:00.000Z",
        lineItems: [
          {
            shopifyOrderId: 10,
            title: "Shared Temu title [Blue 10 pack]",
            quantity: 3,
            sku: null,
            temuSku: "TEMU-BBB",
          },
        ],
      }),
    ],
  });

  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.unitsSold90d, 3);
  assert.equal(rows[0]?.optionDetails, "Blue 10 pack");
}

function testSaveRules() {
  const products = [
    { sku: "PACK10", unitCost: 2, defaultPostage: null, temuSku: null },
    { sku: "OTHER", unitCost: 1, defaultPostage: null, temuSku: null },
    { sku: "MISSING", unitCost: null, defaultPostage: null, temuSku: null },
  ];
  const aliases: [] = [];
  const catalog = buildProductCatalog(products);
  const index = buildCatalogSkuIndex(products, aliases);

  const beforeCutoff = planOrderFill({
    productSku: "PACK10",
    catalog,
    index,
    order: order({
      shopifyId: 1,
      createdAt: "2026-06-26T22:59:59.000Z",
    }),
  });
  assert.equal(beforeCutoff.action, "skip");

  const onCutoff = planOrderFill({
    productSku: "PACK10",
    catalog,
    index,
    order: order({
      shopifyId: 2,
      createdAt: "2026-06-26T23:00:00.000Z",
    }),
  });
  assert.equal(onCutoff.action, "fill");
  assert.equal(onCutoff.productCost, 2);

  const alreadyCosted = planOrderFill({
    productSku: "PACK10",
    catalog,
    index,
    order: order({
      shopifyId: 3,
      productCost: 4.5,
    }),
  });
  assert.equal(alreadyCosted.action, "leave-unchanged");

  const manual = planOrderFill({
    productSku: "PACK10",
    catalog,
    index,
    order: order({
      shopifyId: 4,
      productCost: 9,
      productCostManual: true,
    }),
  });
  assert.equal(manual.action, "leave-unchanged");

  const partial = planOrderFill({
    productSku: "PACK10",
    catalog,
    index,
    order: order({
      shopifyId: 5,
      lineItems: [
        {
          shopifyOrderId: 5,
          title: "Known",
          quantity: 1,
          sku: "PACK10",
          temuSku: null,
        },
        {
          shopifyOrderId: 5,
          title: "Unknown",
          quantity: 1,
          sku: "MISSING",
          temuSku: null,
        },
      ],
    }),
  });
  assert.equal(partial.action, "skip");
  assert.match(partial.reason, /every line/i);

  const filled = planOrderFill({
    productSku: "PACK10",
    catalog,
    index,
    order: order({ shopifyId: 6 }),
  });
  assert.equal(filled.action, "fill");
  const expected = computeOrderFinancials({
    productCost: 2,
    shippingLabelCost: 1.55,
    tags: "eBay-GB",
    ebayFeeRate: null,
    ebayAdsFeeRate: null,
    ebayFeesActual: 1.91,
    ebayAdsFeeActual: 0.42,
    revenue: 10,
    refundAmount: 0,
    ebayOrderId: "03-00000-00000",
  });
  assert.equal(filled.cost, expected.cost);
  assert.equal(filled.profit, expected.profit);
  // Stored eBay fee already includes ads: 2*1.2 + 1.55 + 1.91 = 5.86
  assert.equal(filled.cost, 5.86);
  assert.notEqual(filled.cost, 5.86 + 0.42);

  const preview = previewMissingCostSave({
    productSku: "PACK10",
    unitCost: 2,
    products: products.map((row) =>
      row.sku === "PACK10" ? { ...row, unitCost: null } : row,
    ),
    aliases,
    orders: [
      order({ shopifyId: 2, createdAt: "2026-06-26T23:00:00.000Z" }),
      order({ shopifyId: 3, productCost: 4.5 }),
      order({ shopifyId: 1, createdAt: "2026-06-26T22:59:59.000Z" }),
    ],
  });
  assert.equal(preview.ordersWouldFill, 1);
  assert.equal(preview.ordersAlreadyHaveCost, 1);
}

function testDuplicateSkus() {
  const products = [
    { sku: "AbC-1", temuSku: "Temu-9" },
    { sku: "OTHER", temuSku: null },
  ];
  const aliases = [{ catalogSku: "OTHER", temuSku: "Alias-7" }];

  assert.equal(
    findDuplicateSku({ sku: "  abc-1  ", products, aliases }),
    "SKU AbC-1 already exists.",
  );
  assert.match(
    findDuplicateSku({ sku: "temu-9", products, aliases }) ?? "",
    /Temu SKU alias/,
  );
  assert.match(
    findDuplicateSku({ sku: " alias-7 ", products, aliases }) ?? "",
    /Temu SKU alias/,
  );
  assert.equal(findDuplicateSku({ sku: "NEW-1", products, aliases }), null);
}

function testCostParsing() {
  assert.equal(parseCostInput("1.25").ok, true);
  assert.equal(parseCostInput("-1").ok, false);
  assert.equal(parseCostInput("abc").ok, false);
  assert.equal(parseCostInput("").ok, false);
}

function testNoQuickbooksImports() {
  const files = [
    "src/lib/products/missing-costs.ts",
    "src/lib/products/missing-costs-store.ts",
    "src/lib/products/missing-costs-save.ts",
    "src/app/api/products/missing-costs/route.ts",
    "src/app/api/products/missing-costs/save/route.ts",
    "src/app/api/products/missing-costs/add/route.ts",
    "src/app/api/products/missing-costs/preview/route.ts",
  ];

  for (const file of files) {
    const source = readFileSync(path.join(process.cwd(), file), "utf8");
    assert.equal(
      /quickbooks/i.test(source),
      false,
      `${file} must not import or call QuickBooks`,
    );
  }
}

function testSortHelper() {
  const rows: MissingCostRow[] = [
    {
      sku: "B",
      name: "B",
      optionDetails: null,
      optionDetailsUnknown: false,
      channels: ["Other"],
      unitsSold90d: 0,
      soldRecently: false,
      live: false,
      liveKnown: true,
      temuSku: null,
      supplierCode: null,
      searchText: "b",
    },
    {
      sku: "A",
      name: "A",
      optionDetails: null,
      optionDetailsUnknown: false,
      channels: ["eBay"],
      unitsSold90d: 1,
      soldRecently: true,
      live: true,
      liveKnown: true,
      temuSku: null,
      supplierCode: null,
      searchText: "a",
    },
  ];
  assert.deepEqual(
    sortMissingCostRows(rows).map((row) => row.sku),
    ["A", "B"],
  );
}

testOrderingSoldRecentlyFirst();
testBracketAndTemuAliasResolution();
testSaveRules();
testDuplicateSkus();
testCostParsing();
testNoQuickbooksImports();
testSortHelper();

console.log("test-missing-costs: all assertions passed");
