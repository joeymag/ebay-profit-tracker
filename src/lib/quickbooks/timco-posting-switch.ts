export const TIMCO_QB_POSTING_ENABLED_SETTING = "TIMCO_QB_POSTING_ENABLED";

export function isTimcoQbPostingEnabled(): boolean {
  return process.env.TIMCO_QB_POSTING_ENABLED?.trim().toLowerCase() === "true";
}

export const TIMCO_QB_POSTING_DISABLED_MESSAGE =
  "Timco QuickBooks posting is off. TIMCO_QB_POSTING_ENABLED defaults to false, so only a dry run is allowed.";

export function assertTimcoQbPostingAllowed(source: string): void {
  if (isTimcoQbPostingEnabled()) return;
  throw new Error(`${TIMCO_QB_POSTING_DISABLED_MESSAGE} Refused ${source}.`);
}
