import { getQuickbooksAccessToken } from "@/lib/quickbooks/auth";
import { getQuickbooksConfig } from "@/lib/quickbooks/config";
import { QuickbooksApiError } from "@/lib/quickbooks/errors";
import { assertQuickbooksPayloadPostingAllowed } from "@/lib/quickbooks/posting-switches";
import { assertTimcoQbPostingAllowed } from "@/lib/quickbooks/timco-posting-switch";

const MINOR_VERSION = "75";

export async function quickbooksFetch<T>(
  path: string,
  init?: { method?: "GET" | "POST"; body?: unknown },
): Promise<T> {
  const { apiBaseUrl } = getQuickbooksConfig();
  const { accessToken, realmId } = await getQuickbooksAccessToken();
  const url = new URL(
    `${apiBaseUrl}/v3/company/${encodeURIComponent(realmId)}${path.startsWith("/") ? path : `/${path}`}`,
  );
  if (!url.searchParams.has("minorversion")) {
    url.searchParams.set("minorversion", MINOR_VERSION);
  }

  const method = init?.method ?? "GET";
  const response = await fetch(url, {
    method,
    cache: "no-store",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: "application/json",
      ...(method === "POST" ? { "Content-Type": "application/json" } : {}),
    },
    body: method === "POST" ? JSON.stringify(init?.body ?? {}) : undefined,
  });

  const text = await response.text();
  if (!response.ok) {
    throw new QuickbooksApiError(
      `QuickBooks API error (${response.status})`,
      response.status,
      text,
    );
  }

  return text ? (JSON.parse(text) as T) : ({} as T);
}

type CompanyInfoResponse = {
  CompanyInfo?: { CompanyName?: string };
};

export async function fetchQuickbooksCompanyName(
  realmId: string,
): Promise<string | null> {
  const data = await quickbooksFetch<CompanyInfoResponse>(
    `/companyinfo/${encodeURIComponent(realmId)}`,
  );
  return data.CompanyInfo?.CompanyName?.trim() || null;
}

export type QuickbooksReport = {
  Columns?: {
    Column?: Array<{ ColTitle?: string; ColType?: string }>;
  };
  Rows?: { Row?: QuickbooksReportRow[] };
};

export type QuickbooksReportRow = {
  type?: string;
  ColData?: Array<{ value?: string; id?: string }>;
  Rows?: { Row?: QuickbooksReportRow[] };
  Header?: { ColData?: Array<{ value?: string }> };
};

export async function fetchTransactionListReport(
  startDate: string,
  endDate: string,
): Promise<QuickbooksReport> {
  const params = new URLSearchParams({
    start_date: startDate,
    end_date: endDate,
    minorversion: MINOR_VERSION,
  });
  return quickbooksFetch<QuickbooksReport>(
    `/reports/TransactionList?${params.toString()}`,
  );
}

type AccountQueryResponse = {
  QueryResponse?: {
    Account?: Array<{ Id?: string; Name?: string; Active?: boolean }>;
  };
};

export async function fetchQuickbooksAccounts(): Promise<
  Array<{ Id: string; Name: string; Active?: boolean }>
> {
  const query = encodeURIComponent("select Id, Name, Active from Account maxresults 1000");
  const data = await quickbooksFetch<AccountQueryResponse>(`/query?query=${query}`);
  return (data.QueryResponse?.Account ?? [])
    .filter((account) => account.Id && account.Name)
    .map((account) => ({
      Id: account.Id as string,
      Name: account.Name as string,
      Active: account.Active,
    }));
}

type TaxCodeQueryResponse = {
  QueryResponse?: {
    TaxCode?: Array<{
      Id?: string;
      Name?: string;
      Active?: boolean;
      SalesTaxRateList?: {
        TaxRateDetail?: Array<{ TaxRateRef?: { value?: string; name?: string } }>;
      };
      PurchaseTaxRateList?: {
        TaxRateDetail?: Array<{ TaxRateRef?: { value?: string; name?: string } }>;
      };
    }>;
  };
};

export type QuickbooksTaxCodeRef = {
  Id: string;
  Name: string;
  Active?: boolean;
  salesTaxRateId: string | null;
  purchaseTaxRateId: string | null;
};

export async function fetchQuickbooksTaxCodes(): Promise<QuickbooksTaxCodeRef[]> {
  const query = encodeURIComponent(
    "select Id, Name, Active, SalesTaxRateList, PurchaseTaxRateList from TaxCode maxresults 1000",
  );
  const data = await quickbooksFetch<TaxCodeQueryResponse>(`/query?query=${query}`);
  return (data.QueryResponse?.TaxCode ?? [])
    .filter((code) => code.Id && code.Name)
    .map((code) => ({
      Id: code.Id as string,
      Name: code.Name as string,
      Active: code.Active,
      salesTaxRateId:
        code.SalesTaxRateList?.TaxRateDetail?.[0]?.TaxRateRef?.value ?? null,
      purchaseTaxRateId:
        code.PurchaseTaxRateList?.TaxRateDetail?.[0]?.TaxRateRef?.value ?? null,
    }));
}

type JournalQueryResponse = {
  QueryResponse?: {
    JournalEntry?: Array<{ Id?: string; DocNumber?: string }>;
  };
};

export async function findJournalEntryByDocNumber(
  docNumber: string,
): Promise<{ Id: string; DocNumber?: string } | null> {
  const escaped = docNumber.replace(/'/g, "\\'");
  const query = encodeURIComponent(
    `select Id, DocNumber from JournalEntry where DocNumber = '${escaped}'`,
  );
  const data = await quickbooksFetch<JournalQueryResponse>(`/query?query=${query}`);
  const match = data.QueryResponse?.JournalEntry?.[0];
  if (!match?.Id) return null;
  return { Id: match.Id, DocNumber: match.DocNumber };
}

export async function createJournalEntry(
  payload: unknown,
): Promise<{ Id: string }> {
  assertQuickbooksPayloadPostingAllowed(payload, "createJournalEntry");
  const data = await quickbooksFetch<{ JournalEntry?: { Id?: string } }>(
    "/journalentry",
    { method: "POST", body: payload },
  );
  const id = data.JournalEntry?.Id;
  if (!id) {
    throw new Error("QuickBooks did not return a journal entry id.");
  }
  return { Id: id };
}

export type QuickbooksJournalEntry = {
  Id: string;
  SyncToken: string;
  DocNumber?: string;
  TxnDate?: string;
  PrivateNote?: string;
  GlobalTaxCalculation?: string;
  TxnTaxDetail?: {
    TxnTaxCodeRef?: { value?: string };
    TaxLine?: Array<{
      Amount?: number;
      TaxLineDetail?: {
        TaxRateRef?: { value?: string };
        PercentBased?: boolean;
        TaxPercent?: number;
        NetAmountTaxable?: number;
      };
    }>;
  };
  Line?: Array<{
    Id?: string;
    Amount?: number;
    Description?: string;
    DetailType?: string;
    JournalEntryLineDetail?: {
      PostingType?: string;
      AccountRef?: { name?: string; value?: string };
      TaxCodeRef?: { name?: string; value?: string };
      TaxApplicableOn?: string;
      TaxAmount?: number;
    };
  }>;
};

export async function fetchJournalEntry(
  id: string,
): Promise<QuickbooksJournalEntry> {
  const data = await quickbooksFetch<{ JournalEntry?: QuickbooksJournalEntry }>(
    `/journalentry/${encodeURIComponent(id)}`,
  );
  const entry = data.JournalEntry;
  if (!entry?.Id || entry.SyncToken == null) {
    throw new Error(`QuickBooks journal entry ${id} was not found.`);
  }
  return entry;
}

export async function updateJournalEntry(
  payload: unknown,
): Promise<{ Id: string; SyncToken?: string }> {
  assertQuickbooksPayloadPostingAllowed(payload, "updateJournalEntry");
  const data = await quickbooksFetch<{
    JournalEntry?: { Id?: string; SyncToken?: string };
  }>("/journalentry", { method: "POST", body: payload });
  const id = data.JournalEntry?.Id;
  if (!id) {
    throw new Error("QuickBooks did not return an updated journal entry id.");
  }
  return { Id: id, SyncToken: data.JournalEntry?.SyncToken };
}

export type QuickbooksVendor = {
  Id: string;
  DisplayName: string;
  CompanyName?: string;
  Active?: boolean;
};

export async function fetchQuickbooksVendor(
  id: string,
): Promise<QuickbooksVendor | null> {
  const escaped = id.replace(/'/g, "\\'");
  const query = encodeURIComponent(
    `select Id, DisplayName, CompanyName, Active from Vendor where Id = '${escaped}'`,
  );
  const data = await quickbooksFetch<{
    QueryResponse?: {
      Vendor?: Array<{
        Id?: string;
        DisplayName?: string;
        CompanyName?: string;
        Active?: boolean;
      }>;
    };
  }>(`/query?query=${query}`);
  const vendor = data.QueryResponse?.Vendor?.[0];
  if (!vendor?.Id || !vendor.DisplayName) return null;
  return {
    Id: vendor.Id,
    DisplayName: vendor.DisplayName,
    CompanyName: vendor.CompanyName,
    Active: vendor.Active,
  };
}

export type QuickbooksTaxRate = {
  Id: string;
  Name: string;
  RateValue?: number;
  Active?: boolean;
};

export async function fetchQuickbooksTaxRate(
  id: string,
): Promise<QuickbooksTaxRate | null> {
  const escaped = id.replace(/'/g, "\\'");
  const query = encodeURIComponent(
    `select Id, Name, RateValue, Active from TaxRate where Id = '${escaped}'`,
  );
  const data = await quickbooksFetch<{
    QueryResponse?: {
      TaxRate?: Array<{
        Id?: string;
        Name?: string;
        RateValue?: number;
        Active?: boolean;
      }>;
    };
  }>(`/query?query=${query}`);
  const rate = data.QueryResponse?.TaxRate?.[0];
  if (!rate?.Id || !rate.Name) return null;
  return {
    Id: rate.Id,
    Name: rate.Name,
    RateValue: rate.RateValue,
    Active: rate.Active,
  };
}

export type QuickbooksBillRef = {
  Id: string;
  DocNumber?: string;
  VendorRef?: { value?: string; name?: string };
  TxnDate?: string;
  TotalAmt?: number;
};

export async function findQuickbooksBillByDocNumber(
  docNumber: string,
  vendorId: string,
): Promise<QuickbooksBillRef | null> {
  const escapedDoc = docNumber.replace(/'/g, "\\'");
  const query = encodeURIComponent(
    `select Id, DocNumber, VendorRef, TxnDate, TotalAmt from Bill where DocNumber = '${escapedDoc}'`,
  );
  const data = await quickbooksFetch<{
    QueryResponse?: { Bill?: QuickbooksBillRef[] };
  }>(`/query?query=${query}`);
  const match = (data.QueryResponse?.Bill ?? []).find(
    (bill) => bill.Id && bill.VendorRef?.value === vendorId,
  );
  if (!match?.Id) return null;
  return match;
}

export async function createBill(payload: unknown): Promise<{ Id: string }> {
  assertTimcoQbPostingAllowed("createBill");
  const data = await quickbooksFetch<{ Bill?: { Id?: string } }>("/bill", {
    method: "POST",
    body: payload,
  });
  const id = data.Bill?.Id;
  if (!id) {
    throw new Error("QuickBooks did not return a bill id.");
  }
  return { Id: id };
}

export async function fetchAccountBalanceByName(
  name: string,
): Promise<number | null> {
  const escaped = name.replace(/'/g, "\\'");
  const query = encodeURIComponent(
    `select Id, Name, CurrentBalance from Account where Name = '${escaped}'`,
  );
  const data = await quickbooksFetch<{
    QueryResponse?: {
      Account?: Array<{ Name?: string; CurrentBalance?: number }>;
    };
  }>(`/query?query=${query}`);
  const match = data.QueryResponse?.Account?.[0];
  if (!match || match.CurrentBalance == null) return null;
  return match.CurrentBalance;
}
