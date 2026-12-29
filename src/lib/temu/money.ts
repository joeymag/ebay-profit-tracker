export type TemuMoney = { amount?: number | string; currency?: string };

export function roundTemuMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Temu often returns integer minor units (pence). */
export function temuMinorToMajor(money: TemuMoney | number | string | null | undefined): number {
  if (money == null) return 0;
  const raw =
    typeof money === "object" ? Number(money.amount) : Number(money);
  if (!Number.isFinite(raw)) return 0;
  const major = Number.isInteger(raw) ? raw / 100 : raw;
  return roundTemuMoney(major);
}

export function temuMoneyOrNull(
  money: TemuMoney | number | string | null | undefined,
): number | null {
  if (money == null) return null;
  if (typeof money === "object" && money.amount == null) return null;
  const value = temuMinorToMajor(money);
  return Number.isFinite(value) ? value : null;
}
