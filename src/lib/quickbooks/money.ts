export function toPence(value: number): number {
  return Math.round(value * 100);
}

export function fromPence(pence: number): number {
  return pence / 100;
}

export function roundMoney(value: number): number {
  return fromPence(toPence(value));
}

export function asMoney(value: number | string | null | undefined): number | null {
  if (value == null || value === "") return null;
  const amount = typeof value === "number" ? value : Number(value);
  return Number.isFinite(amount) ? roundMoney(amount) : null;
}

export function moneyOrZero(value: number | string | null | undefined): number {
  return asMoney(value) ?? 0;
}

/** VAT-inclusive UK standard rate: VAT is one sixth of the gross price. */
export function splitInclusiveStandardVat(grossSale: number): {
  netSale: number;
  vatAmount: number;
} {
  const sign = grossSale < 0 ? -1 : 1;
  const pence = toPence(Math.abs(grossSale));
  const vatPence = Math.round(pence / 6);
  return {
    vatAmount: sign * fromPence(vatPence),
    netSale: sign * fromPence(pence - vatPence),
  };
}
