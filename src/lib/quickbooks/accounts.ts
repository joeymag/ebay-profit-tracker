export type ImportChannel = "ebay" | "amazon" | "temu";

export const QUICKBOOKS_COMPANY_NAME = "TS TRADE SUPPLIES LTD";

export const CHANNEL_ACCOUNTS: Record<
  ImportChannel,
  { sales: string; fees: string; clearing: string; advertising?: string }
> = {
  ebay: {
    sales: "eBay sales",
    fees: "eBay fees",
    clearing: "eBay clearing",
    advertising: "eBay advertising",
  },
  amazon: {
    sales: "Amazon sales",
    fees: "Amazon fees",
    clearing: "Amazon clearing",
  },
  temu: {
    sales: "Temu sales",
    fees: "Temu fees",
    clearing: "Temu clearing",
  },
};

export const POSTAGE_ACCOUNT = "shipping and delivery";

export const EBAY_ADVERTISING_ACCOUNT = "eBay advertising";

export const VAT_CONTROL_ACCOUNT = "VAT Control";

export const SUBSCRIPTIONS_ACCOUNT = "Subscriptions";

export const STANDARD_VAT_CODE = "20.0% S";

export const BANK_ACCOUNTS = [
  "Mr Joe Williams (6060)",
  "tstrade (3312)",
] as const;

/** Third-party flat labels and the #2127 off-balance label are paid from this bank account. */
export const TEMU_BANK_POSTAGE_ACCOUNT = BANK_ACCOUNTS[1];

export const INACTIVE_ACCOUNT_NAMES = [
  "Channel Clearing",
  "Channel clearing account",
  "Channel clearing account - GBP",
  "Channel payouts",
  "Channel sales",
  "Channel selling fees",
  "temu",
] as const;

export function normalizeAccountName(name: string): string {
  return name.replace(/\s+/g, " ").trim().toLowerCase();
}

export function accountNamesMatch(left: string, right: string): boolean {
  return normalizeAccountName(left) === normalizeAccountName(right);
}

export function isInactiveAccountName(name: string): boolean {
  const trimmed = name.trim();
  if (/\(deleted\)/i.test(trimmed)) return true;
  return INACTIVE_ACCOUNT_NAMES.some(
    (inactive) => inactive.toLowerCase() === trimmed.toLowerCase(),
  );
}

export function channelAccounts(channel: ImportChannel) {
  return CHANNEL_ACCOUNTS[channel];
}
