export const TEMU_QB_POSTING_ENABLED_SETTING = "TEMU_QB_POSTING_ENABLED";
export const EBAY_QB_POSTING_ENABLED_SETTING = "EBAY_QB_POSTING_ENABLED";
export const AMAZON_QB_POSTING_ENABLED_SETTING = "AMAZON_QB_POSTING_ENABLED";
export const MONTHLY_SUBSCRIPTION_QB_POSTING_ENABLED_SETTING =
  "MONTHLY_SUBSCRIPTION_QB_POSTING_ENABLED";

function envFlagOn(name: string): boolean {
  return process.env[name]?.trim().toLowerCase() === "true";
}

export function isTemuQbPostingEnabled(): boolean {
  return envFlagOn(TEMU_QB_POSTING_ENABLED_SETTING);
}

export function isEbayQbPostingEnabled(): boolean {
  return envFlagOn(EBAY_QB_POSTING_ENABLED_SETTING);
}

export function isAmazonQbPostingEnabled(): boolean {
  return envFlagOn(AMAZON_QB_POSTING_ENABLED_SETTING);
}

export function isMonthlySubscriptionQbPostingEnabled(): boolean {
  return envFlagOn(MONTHLY_SUBSCRIPTION_QB_POSTING_ENABLED_SETTING);
}

export function postingSwitchSnapshot() {
  return {
    temu: isTemuQbPostingEnabled(),
    ebay: isEbayQbPostingEnabled(),
    amazon: isAmazonQbPostingEnabled(),
    monthlySubscriptions: isMonthlySubscriptionQbPostingEnabled(),
    temuEnv: process.env.TEMU_QB_POSTING_ENABLED ?? null,
    ebayEnv: process.env.EBAY_QB_POSTING_ENABLED ?? null,
    amazonEnv: process.env.AMAZON_QB_POSTING_ENABLED ?? null,
    monthlyEnv: process.env.MONTHLY_SUBSCRIPTION_QB_POSTING_ENABLED ?? null,
  };
}

export const TEMU_QB_POSTING_DISABLED_MESSAGE =
  "Temu QuickBooks posting is off. TEMU_QB_POSTING_ENABLED defaults to false, so only a dry run is allowed.";
export const EBAY_QB_POSTING_DISABLED_MESSAGE =
  "eBay QuickBooks posting is off. EBAY_QB_POSTING_ENABLED defaults to false, so only a dry run is allowed.";
export const AMAZON_QB_POSTING_DISABLED_MESSAGE =
  "Amazon QuickBooks posting is off. AMAZON_QB_POSTING_ENABLED defaults to false, so only a dry run is allowed.";
export const MONTHLY_SUBSCRIPTION_QB_POSTING_DISABLED_MESSAGE =
  "Monthly subscription QuickBooks posting is off. MONTHLY_SUBSCRIPTION_QB_POSTING_ENABLED defaults to false, so only a dry run is allowed.";

export function assertTemuQbPostingAllowed(source: string): void {
  if (isTemuQbPostingEnabled()) return;
  throw new Error(`${TEMU_QB_POSTING_DISABLED_MESSAGE} Refused ${source}.`);
}

export function assertEbayQbPostingAllowed(source: string): void {
  if (isEbayQbPostingEnabled()) return;
  throw new Error(`${EBAY_QB_POSTING_DISABLED_MESSAGE} Refused ${source}.`);
}

export function assertAmazonQbPostingAllowed(source: string): void {
  if (isAmazonQbPostingEnabled()) return;
  throw new Error(`${AMAZON_QB_POSTING_DISABLED_MESSAGE} Refused ${source}.`);
}

export function assertMonthlySubscriptionQbPostingAllowed(source: string): void {
  if (isMonthlySubscriptionQbPostingEnabled()) return;
  throw new Error(
    `${MONTHLY_SUBSCRIPTION_QB_POSTING_DISABLED_MESSAGE} Refused ${source}.`,
  );
}

function payloadText(payload: unknown, key: string): string {
  if (!payload || typeof payload !== "object") return "";
  const value = (payload as Record<string, unknown>)[key];
  return typeof value === "string" ? value.trim() : "";
}

function payloadAccountNames(payload: unknown): string[] {
  if (!payload || typeof payload !== "object") return [];
  const lines = (payload as { Line?: unknown }).Line;
  if (!Array.isArray(lines)) return [];
  return lines
    .map((line) => {
      if (!line || typeof line !== "object") return "";
      const detail = (line as { JournalEntryLineDetail?: { AccountRef?: { name?: string } } })
        .JournalEntryLineDetail;
      return detail?.AccountRef?.name?.trim().toLowerCase() ?? "";
    })
    .filter(Boolean);
}

export function detectQuickbooksPayloadChannel(
  payload: unknown,
): "temu" | "ebay" | "amazon" | "subscription" | null {
  const docNumber = payloadText(payload, "DocNumber");
  const privateNote = payloadText(payload, "PrivateNote");
  if (/^(TM-|TR-|TP-)/i.test(docNumber) || /^temu\b/i.test(privateNote)) {
    return "temu";
  }
  if (/^(EB-SUB-|AM-SUB-|SH-SUB-)/i.test(docNumber)) return "subscription";
  if (/^(EB-|ER-|EP-)/i.test(docNumber) || /^ebay\b/i.test(privateNote)) {
    return "ebay";
  }
  if (/^(AM|AR|AP)/i.test(docNumber) || /^amazon\b/i.test(privateNote)) {
    return "amazon";
  }
  const accounts = payloadAccountNames(payload);
  if (accounts.some((name) => name === "temu sales" || name === "temu fees" || name === "temu clearing")) {
    return "temu";
  }
  if (accounts.some((name) => name === "ebay sales" || name === "ebay fees" || name === "ebay clearing")) {
    return "ebay";
  }
  if (accounts.some((name) => name === "amazon sales" || name === "amazon fees" || name === "amazon clearing")) {
    return "amazon";
  }
  if (accounts.includes("subscriptions")) return "subscription";
  return null;
}

export function isTemuQuickbooksJournalPayload(payload: unknown): boolean {
  return detectQuickbooksPayloadChannel(payload) === "temu";
}

export function assertTemuQuickbooksPayloadAllowed(
  payload: unknown,
  source: string,
): void {
  if (!isTemuQuickbooksJournalPayload(payload)) return;
  assertTemuQbPostingAllowed(source);
}

export function assertQuickbooksPayloadPostingAllowed(
  payload: unknown,
  source: string,
): void {
  const channel = detectQuickbooksPayloadChannel(payload);
  if (channel === "temu") assertTemuQbPostingAllowed(source);
  if (channel === "ebay") assertEbayQbPostingAllowed(source);
  if (channel === "amazon") assertAmazonQbPostingAllowed(source);
  if (channel === "subscription") {
    assertMonthlySubscriptionQbPostingAllowed(source);
  }
}

export function isChannelQbPostingEnabled(
  channel: "temu" | "ebay" | "amazon" | "subscription",
): boolean {
  if (channel === "temu") return isTemuQbPostingEnabled();
  if (channel === "ebay") return isEbayQbPostingEnabled();
  if (channel === "amazon") return isAmazonQbPostingEnabled();
  return isMonthlySubscriptionQbPostingEnabled();
}
