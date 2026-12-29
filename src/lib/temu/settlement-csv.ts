export type TemuSettlementCsvRow = {
  date: string;
  txnDate: string;
  transactionType: string;
  externalId: string;
  productDetails: string;
  productCharges: number;
  otherAmount: number;
  total: number;
  currency: string;
};

export type TemuUnsettledCsvRow = {
  orderId: string;
  createdAt: string;
  status: string;
  estimatedSettlement: number;
  estimatedPayment: number;
  estimatedRefund: number;
  currency: string;
};

const MONTHS: Record<string, string> = {
  jan: "01",
  feb: "02",
  mar: "03",
  apr: "04",
  may: "05",
  jun: "06",
  jul: "07",
  aug: "08",
  sep: "09",
  oct: "10",
  nov: "11",
  dec: "12",
};

export function parseCsvLine(line: string): string[] {
  const cols: string[] = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i]!;
    if (char === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }
    if (char === "," && !inQuotes) {
      cols.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  cols.push(current);
  return cols.map((value) => value.trim());
}

export function parseTemuFinanceDate(value: string): string | null {
  const match = value.trim().match(/^([A-Za-z]{3})\s+(\d{1,2}),\s+(\d{4})$/);
  if (!match) return null;
  const month = MONTHS[match[1]!.slice(0, 3).toLowerCase()];
  if (!month) return null;
  return `${match[3]}-${month}-${match[2]!.padStart(2, "0")}`;
}

function money(value: string | undefined): number {
  const amount = Number(String(value ?? "").replace(/,/g, ""));
  return Number.isFinite(amount) ? Math.round(amount * 100) / 100 : 0;
}

export function parseTemuSettlementCsv(text: string): TemuSettlementCsvRow[] {
  const lines = text
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return [];
  const header = parseCsvLine(lines[0]!).map((value) => value.toLowerCase());
  const dateIdx = header.findIndex((value) => value === "date");
  const typeIdx = header.findIndex((value) => value === "transaction type");
  const idIdx = header.findIndex((value) => value === "order id");
  const detailsIdx = header.findIndex((value) => value === "product details");
  const productIdx = header.findIndex((value) => value === "total product charges");
  const otherIdx = header.findIndex((value) => value === "other");
  const totalIdx = header.findIndex((value) => value === "total");
  const currencyIdx = header.findIndex((value) => value === "currency");
  if (dateIdx < 0 || typeIdx < 0 || idIdx < 0 || totalIdx < 0) {
    throw new Error("That file is not a Temu Finance transactions CSV.");
  }

  const rows: TemuSettlementCsvRow[] = [];
  for (const line of lines.slice(1)) {
    const cols = parseCsvLine(line);
    const date = cols[dateIdx] ?? "";
    const txnDate = parseTemuFinanceDate(date);
    const transactionType = cols[typeIdx] ?? "";
    const externalId = cols[idIdx] ?? "";
    if (!txnDate || !transactionType || !externalId) continue;
    rows.push({
      date,
      txnDate,
      transactionType,
      externalId,
      productDetails: detailsIdx >= 0 ? (cols[detailsIdx] ?? "") : "",
      productCharges: productIdx >= 0 ? money(cols[productIdx]) : 0,
      otherAmount: otherIdx >= 0 ? money(cols[otherIdx]) : 0,
      total: money(cols[totalIdx]),
      currency: (currencyIdx >= 0 ? cols[currencyIdx] : "GBP") || "GBP",
    });
  }
  return rows;
}

export function parseTemuUnsettledCsv(text: string): TemuUnsettledCsvRow[] {
  const lines = text
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const start = lines.findIndex((line) => /order id/i.test(line));
  if (start < 0) return [];
  const header = parseCsvLine(lines[start]!).map((value) => value.toLowerCase());
  const idIdx = header.findIndex((value) => value === "order id");
  const createdIdx = header.findIndex((value) => value === "order creation date");
  const statusIdx = header.findIndex((value) => value === "order status");
  const totalIdx = header.findIndex((value) => value === "est. total settlement amount");
  const paymentIdx = header.findIndex(
    (value) => value === "est. order payment settlement amount",
  );
  const refundIdx = header.findIndex(
    (value) => value === "est. refund settlement amount",
  );
  const currencyIdx = header.findIndex((value) => value === "currency");
  const rows: TemuUnsettledCsvRow[] = [];
  for (const line of lines.slice(start + 1)) {
    const cols = parseCsvLine(line);
    const orderId = cols[idIdx] ?? "";
    if (!orderId.startsWith("PO-")) continue;
    rows.push({
      orderId,
      createdAt: cols[createdIdx] ?? "",
      status: cols[statusIdx] ?? "",
      estimatedSettlement: money(cols[totalIdx]),
      estimatedPayment: money(cols[paymentIdx]),
      estimatedRefund: money(cols[refundIdx]),
      currency: (cols[currencyIdx] ?? "GBP") || "GBP",
    });
  }
  return rows;
}

export function summarizeTemuSettlementRows(rows: TemuSettlementCsvRow[]) {
  const byType: Record<string, { count: number; total: number }> = {};
  for (const row of rows) {
    const current = byType[row.transactionType] ?? { count: 0, total: 0 };
    current.count += 1;
    current.total = Math.round((current.total + row.total) * 100) / 100;
    byType[row.transactionType] = current;
  }
  return byType;
}
