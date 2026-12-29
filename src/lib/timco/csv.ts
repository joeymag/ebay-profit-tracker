import { readFileSync } from "node:fs";

import { fromPence, toPence } from "@/lib/quickbooks/money";

export const TIMCO_CSV_PATH = "timco-post-from-2026-06-27.csv";
export const TIMCO_EXPECTED_ROW_COUNT = 35;
export const TIMCO_INCORPORATION_DATE = "2026-06-27";
export const TIMCO_EXPECTED_TOTALS = {
  netPence: 167391,
  vatPence: 33479,
  totalPence: 200870,
} as const;
export const TIMCO_TEST_BILL = {
  docNo: "SIN2692401",
  date: "2026-08-06",
  netPence: 5183,
  vatPence: 1037,
  totalPence: 6220,
} as const;

export type TimcoCsvRow = {
  docNo: string;
  date: string;
  type: string;
  net: number;
  vat: number;
  total: number;
  netPence: number;
  vatPence: number;
  totalPence: number;
  lineCount: number | null;
  notes: string;
};

export type TimcoCsvValidation = {
  ok: true;
  path: string;
  rowCount: number;
  rows: TimcoCsvRow[];
  totals: {
    net: number;
    vat: number;
    total: number;
    netPence: number;
    vatPence: number;
    totalPence: number;
  };
  expectedTotals: {
    net: number;
    vat: number;
    total: number;
  };
  totalsMatch: true;
};

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let current = "";
  let row: string[] = [];
  let inQuotes = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    const next = text[i + 1];
    if (inQuotes) {
      if (char === '"' && next === '"') {
        current += '"';
        i += 1;
      } else if (char === '"') {
        inQuotes = false;
      } else {
        current += char;
      }
      continue;
    }
    if (char === '"') {
      inQuotes = true;
      continue;
    }
    if (char === ",") {
      row.push(current);
      current = "";
      continue;
    }
    if (char === "\n") {
      row.push(current.replace(/\r$/, ""));
      if (row.some((cell) => cell.trim() !== "")) rows.push(row);
      row = [];
      current = "";
      continue;
    }
    current += char;
  }
  if (current !== "" || row.length > 0) {
    row.push(current.replace(/\r$/, ""));
    if (row.some((cell) => cell.trim() !== "")) rows.push(row);
  }
  return rows;
}

function moneyPence(value: string, label: string, docNo: string): number {
  const amount = Number(value);
  if (!Number.isFinite(amount)) {
    throw new Error(`Timco invoice ${docNo} has an invalid ${label}.`);
  }
  return toPence(amount);
}

export function validateTimcoCsv(path = TIMCO_CSV_PATH): TimcoCsvValidation {
  const parsed = parseCsv(readFileSync(path, "utf8"));
  if (parsed.length < 2) {
    throw new Error("Timco CSV has no invoice rows.");
  }
  const header = parsed[0].map((cell) => cell.trim());
  const required = ["doc_no", "date", "net", "vat", "total"];
  for (const column of required) {
    if (!header.includes(column)) {
      throw new Error(`Timco CSV is missing column ${column}.`);
    }
  }
  const index = Object.fromEntries(header.map((name, i) => [name, i]));
  const rows: TimcoCsvRow[] = [];
  const seen = new Set<string>();

  for (const cells of parsed.slice(1)) {
    const docNo = (cells[index.doc_no] ?? "").trim();
    const date = (cells[index.date] ?? "").trim();
    if (!docNo) throw new Error("Timco CSV has a missing document number.");
    if (seen.has(docNo)) {
      throw new Error(`Timco CSV has a duplicated document number ${docNo}.`);
    }
    seen.add(docNo);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      throw new Error(`Timco invoice ${docNo} has an invalid date.`);
    }
    if (date < TIMCO_INCORPORATION_DATE) {
      throw new Error(
        `Timco invoice ${docNo} is dated ${date}, before 27 June 2026.`,
      );
    }
    const netPence = moneyPence(cells[index.net] ?? "", "net", docNo);
    const vatPence = moneyPence(cells[index.vat] ?? "", "vat", docNo);
    const totalPence = moneyPence(cells[index.total] ?? "", "total", docNo);
    if (netPence + vatPence !== totalPence) {
      throw new Error(
        `Timco invoice ${docNo} failed pence check: net + vat does not equal total.`,
      );
    }
    const lineCountRaw = index.line_count != null ? cells[index.line_count] : "";
    const lineCount = lineCountRaw ? Number(lineCountRaw) : null;
    rows.push({
      docNo,
      date,
      type: (cells[index.type] ?? "").trim(),
      net: fromPence(netPence),
      vat: fromPence(vatPence),
      total: fromPence(totalPence),
      netPence,
      vatPence,
      totalPence,
      lineCount: Number.isFinite(lineCount) ? lineCount : null,
      notes: (cells[index.notes] ?? "").trim(),
    });
  }

  if (rows.length !== TIMCO_EXPECTED_ROW_COUNT) {
    throw new Error(
      `Timco CSV has ${rows.length} rows, expected ${TIMCO_EXPECTED_ROW_COUNT}.`,
    );
  }

  const totals = rows.reduce(
    (sum, row) => ({
      netPence: sum.netPence + row.netPence,
      vatPence: sum.vatPence + row.vatPence,
      totalPence: sum.totalPence + row.totalPence,
    }),
    { netPence: 0, vatPence: 0, totalPence: 0 },
  );
  if (
    totals.netPence !== TIMCO_EXPECTED_TOTALS.netPence ||
    totals.vatPence !== TIMCO_EXPECTED_TOTALS.vatPence ||
    totals.totalPence !== TIMCO_EXPECTED_TOTALS.totalPence
  ) {
    throw new Error(
      `Timco CSV totals ${fromPence(totals.netPence)} / ${fromPence(totals.vatPence)} / ${fromPence(totals.totalPence)} do not match expected 1673.91 / 334.79 / 2008.70.`,
    );
  }

  return {
    ok: true,
    path,
    rowCount: rows.length,
    rows,
    totals: {
      net: fromPence(totals.netPence),
      vat: fromPence(totals.vatPence),
      total: fromPence(totals.totalPence),
      ...totals,
    },
    expectedTotals: {
      net: fromPence(TIMCO_EXPECTED_TOTALS.netPence),
      vat: fromPence(TIMCO_EXPECTED_TOTALS.vatPence),
      total: fromPence(TIMCO_EXPECTED_TOTALS.totalPence),
    },
    totalsMatch: true,
  };
}

export function assertTimcoTestBill(row: TimcoCsvRow): void {
  if (row.docNo !== TIMCO_TEST_BILL.docNo) {
    throw new Error(`Test mode only posts ${TIMCO_TEST_BILL.docNo}.`);
  }
  if (
    row.date !== TIMCO_TEST_BILL.date ||
    row.netPence !== TIMCO_TEST_BILL.netPence ||
    row.vatPence !== TIMCO_TEST_BILL.vatPence ||
    row.totalPence !== TIMCO_TEST_BILL.totalPence
  ) {
    throw new Error(
      "Test invoice SIN2692401 does not match 51.83 + 10.37 = 62.20 on 2026-08-06.",
    );
  }
}
