import {
  accountNamesMatch,
  isInactiveAccountName,
  STANDARD_VAT_CODE,
} from "@/lib/quickbooks/accounts";
import {
  createBill,
  fetchQuickbooksAccounts,
  fetchQuickbooksTaxCodes,
  fetchQuickbooksTaxRate,
  fetchQuickbooksVendor,
  findQuickbooksBillByDocNumber,
  type QuickbooksTaxCodeRef,
} from "@/lib/quickbooks/client";
import {
  assertTimcoQbPostingAllowed,
  isTimcoQbPostingEnabled,
} from "@/lib/quickbooks/timco-posting-switch";
import {
  assertTimcoTestBill,
  TIMCO_TEST_BILL,
  validateTimcoCsv,
  type TimcoCsvRow,
} from "@/lib/timco/csv";

export const TIMCO_VENDOR_ID = "1";
export const TIMCO_VENDOR_NAME = "Timco (T I Midwood & Co Ltd)";
export const TIMCO_TAX_CODE_ID = "6";
export const TIMCO_PURCHASE_TAX_RATE_ID = "6";
export const TIMCO_PRIVATE_NOTE = "Timco stock purchase";
export const TIMCO_COS_ACCOUNT_NAME = "Cost of sales";

export type TimcoBillMode = "dry-run" | "test" | "full";

export type TimcoBillPayload = {
  VendorRef: { value: string; name: string };
  DocNumber: string;
  TxnDate: string;
  DueDate: string;
  PrivateNote: string;
  GlobalTaxCalculation: "TaxExcluded";
  Line: Array<{
    Amount: number;
    DetailType: "AccountBasedExpenseLineDetail";
    Description: string;
    AccountBasedExpenseLineDetail: {
      AccountRef: { value: string; name: string };
      TaxCodeRef: { value: string; name: string };
      BillableStatus: "NotBillable";
    };
  }>;
  TxnTaxDetail: {
    TxnTaxCodeRef: { value: string };
    TotalTax: number;
    TaxLine: Array<{
      Amount: number;
      DetailType: "TaxLineDetail";
      TaxLineDetail: {
        TaxRateRef: { value: string };
        PercentBased: true;
        TaxPercent: 20;
        NetAmountTaxable: number;
      };
    }>;
  };
};

export type TimcoLookup = {
  vendor: {
    id: string;
    displayName: string;
    companyName: string | null;
    active: boolean;
  };
  account: {
    id: string;
    name: string;
    active: boolean;
  };
  taxCode: {
    id: string;
    name: string;
    active: boolean;
    purchaseTaxRateId: string | null;
  };
  taxRate: {
    id: string;
    name: string;
    rateValue: number | null;
    active: boolean;
  };
};

function isCostOfSalesAccount(name: string): boolean {
  const normalized = name.replace(/\s+/g, " ").trim().toLowerCase();
  return (
    normalized === "cost of sales" ||
    normalized === "supplies and materials - cos" ||
    normalized === "supplies and materials – cos"
  );
}

export async function loadTimcoLookups(): Promise<TimcoLookup> {
  const vendor = await fetchQuickbooksVendor(TIMCO_VENDOR_ID);
  if (!vendor) {
    throw new Error("QuickBooks vendor 1 was not found.");
  }
  if (vendor.Active === false) {
    throw new Error("QuickBooks vendor 1 is inactive.");
  }
  const vendorName = vendor.DisplayName.trim();
  const companyName = vendor.CompanyName?.trim() ?? "";
  const vendorMatches =
    vendorName === TIMCO_VENDOR_NAME ||
    companyName === TIMCO_VENDOR_NAME ||
    /timco|midwood/i.test(`${vendorName} ${companyName}`);
  if (!vendorMatches) {
    throw new Error(
      `QuickBooks vendor 1 is "${vendorName}", not ${TIMCO_VENDOR_NAME}.`,
    );
  }

  const accounts = await fetchQuickbooksAccounts();
  const account = accounts.find(
    (item) =>
      isCostOfSalesAccount(item.Name) &&
      item.Active !== false &&
      !isInactiveAccountName(item.Name),
  );
  if (!account) {
    throw new Error('Active QuickBooks account "Cost of sales" was not found.');
  }
  if (accountNamesMatch(account.Name, "temu") || isInactiveAccountName(account.Name)) {
    throw new Error(`Refusing to use inactive account ${account.Name}.`);
  }

  const taxCodes = await fetchQuickbooksTaxCodes();
  const taxCode = taxCodes.find((code) => code.Id === TIMCO_TAX_CODE_ID);
  if (!taxCode) {
    throw new Error("QuickBooks tax code 6 was not found.");
  }
  if (taxCode.Active === false) {
    throw new Error("QuickBooks tax code 6 is inactive.");
  }
  if (taxCode.Name !== STANDARD_VAT_CODE) {
    throw new Error(
      `QuickBooks tax code 6 is "${taxCode.Name}", not ${STANDARD_VAT_CODE}.`,
    );
  }
  if (taxCode.purchaseTaxRateId !== TIMCO_PURCHASE_TAX_RATE_ID) {
    throw new Error(
      `QuickBooks tax code 6 purchase rate is ${taxCode.purchaseTaxRateId ?? "missing"}, not 6.`,
    );
  }

  const taxRate = await fetchQuickbooksTaxRate(TIMCO_PURCHASE_TAX_RATE_ID);
  if (!taxRate) {
    throw new Error("QuickBooks purchase tax rate 6 was not found.");
  }
  if (taxRate.Active === false) {
    throw new Error("QuickBooks purchase tax rate 6 is inactive.");
  }

  return {
    vendor: {
      id: vendor.Id,
      displayName: vendor.DisplayName,
      companyName: vendor.CompanyName ?? null,
      active: true,
    },
    account: {
      id: account.Id,
      name: account.Name,
      active: true,
    },
    taxCode: {
      id: taxCode.Id,
      name: taxCode.Name,
      active: true,
      purchaseTaxRateId: taxCode.purchaseTaxRateId,
    },
    taxRate: {
      id: taxRate.Id,
      name: taxRate.Name,
      rateValue: taxRate.RateValue ?? null,
      active: true,
    },
  };
}

export function buildTimcoBillPayload(
  row: TimcoCsvRow,
  lookup: TimcoLookup,
): TimcoBillPayload {
  return {
    VendorRef: { value: lookup.vendor.id, name: lookup.vendor.displayName },
    DocNumber: row.docNo,
    TxnDate: row.date,
    DueDate: row.date,
    PrivateNote: TIMCO_PRIVATE_NOTE,
    GlobalTaxCalculation: "TaxExcluded",
    Line: [
      {
        Amount: row.net,
        DetailType: "AccountBasedExpenseLineDetail",
        Description: TIMCO_PRIVATE_NOTE,
        AccountBasedExpenseLineDetail: {
          AccountRef: { value: lookup.account.id, name: lookup.account.name },
          TaxCodeRef: { value: lookup.taxCode.id, name: lookup.taxCode.name },
          BillableStatus: "NotBillable",
        },
      },
    ],
    TxnTaxDetail: {
      TxnTaxCodeRef: { value: lookup.taxCode.id },
      TotalTax: row.vat,
      TaxLine: [
        {
          Amount: row.vat,
          DetailType: "TaxLineDetail",
          TaxLineDetail: {
            TaxRateRef: { value: lookup.taxRate.id },
            PercentBased: true,
            TaxPercent: 20,
            NetAmountTaxable: row.net,
          },
        },
      ],
    },
  };
}

export async function runTimcoBillImport(options?: {
  mode?: TimcoBillMode;
  csvPath?: string;
}): Promise<{
  ok: true;
  mode: TimcoBillMode;
  dryRun: boolean;
  postingEnabled: boolean;
  csv: ReturnType<typeof validateTimcoCsv>;
  lookup: TimcoLookup;
  rows: Array<{
    docNo: string;
    date: string;
    net: number;
    vat: number;
    total: number;
    netPlusVatEqualsTotal: true;
    alreadyExists: boolean;
    existingBillId: string | null;
    action: "dry_run" | "skip_existing" | "posted";
    payload: TimcoBillPayload;
  }>;
  testBillPayload: TimcoBillPayload;
  quickbooksWrites: number;
  supabaseWrites: number;
}> {
  const mode = options?.mode ?? "dry-run";
  const csv = validateTimcoCsv(options?.csvPath);
  const lookup = await loadTimcoLookups();
  const dryRun = mode === "dry-run";
  if (!dryRun) {
    assertTimcoQbPostingAllowed(`timco ${mode}`);
  }

  const selected =
    mode === "test"
      ? csv.rows.filter((row) => row.docNo === TIMCO_TEST_BILL.docNo)
      : csv.rows;
  if (mode === "test") {
    const testRow = selected[0];
    if (!testRow) throw new Error("Test invoice SIN2692401 is missing from the CSV.");
    assertTimcoTestBill(testRow);
  }

  const rows = [];
  let quickbooksWrites = 0;
  for (const row of selected) {
    const existing = await findQuickbooksBillByDocNumber(row.docNo, TIMCO_VENDOR_ID);
    const payload = buildTimcoBillPayload(row, lookup);
    if (existing) {
      rows.push({
        docNo: row.docNo,
        date: row.date,
        net: row.net,
        vat: row.vat,
        total: row.total,
        netPlusVatEqualsTotal: true as const,
        alreadyExists: true,
        existingBillId: existing.Id,
        action: "skip_existing" as const,
        payload,
      });
      continue;
    }
    if (dryRun) {
      rows.push({
        docNo: row.docNo,
        date: row.date,
        net: row.net,
        vat: row.vat,
        total: row.total,
        netPlusVatEqualsTotal: true as const,
        alreadyExists: false,
        existingBillId: null,
        action: "dry_run" as const,
        payload,
      });
      continue;
    }
    const created = await createBill(payload);
    quickbooksWrites += 1;
    rows.push({
      docNo: row.docNo,
      date: row.date,
      net: row.net,
      vat: row.vat,
      total: row.total,
      netPlusVatEqualsTotal: true as const,
      alreadyExists: false,
      existingBillId: created.Id,
      action: "posted" as const,
      payload,
    });
  }

  const testRow = csv.rows.find((row) => row.docNo === TIMCO_TEST_BILL.docNo);
  if (!testRow) throw new Error("Test invoice SIN2692401 is missing from the CSV.");

  return {
    ok: true,
    mode,
    dryRun,
    postingEnabled: isTimcoQbPostingEnabled(),
    csv,
    lookup,
    rows,
    testBillPayload: buildTimcoBillPayload(testRow, lookup),
    quickbooksWrites,
    supabaseWrites: 0,
  };
}

export type { QuickbooksTaxCodeRef };
