/** Minimum sell-over-cost markup target (40%). */
export const TARGET_MARKUP_RATE = 0.4;

export type MarkupStatus = "above" | "below" | "incomplete";

export type ChannelMarkup = {
  channel: "eBay" | "Amazon" | "Temu";
  sellPrice: number | null;
  currency: string | null;
  /** Markup on unit cost, e.g. 0.4 = 40%. Null when cost or price is missing. */
  markupRate: number | null;
  status: MarkupStatus;
  /** Sell price needed for the 40% target. */
  targetSellPrice: number | null;
};

export type ProductMarkupSummary = {
  channels: ChannelMarkup[];
  /** Worst priced channel: below wins over above; incomplete if nothing comparable. */
  status: MarkupStatus;
  belowCount: number;
  aboveCount: number;
  pricedCount: number;
};

export function markupRate(
  sellPrice: number | null | undefined,
  unitCost: number | null | undefined,
): number | null {
  if (sellPrice == null || unitCost == null || unitCost <= 0) {
    return null;
  }
  return (sellPrice - unitCost) / unitCost;
}

export function targetSellPrice(
  unitCost: number | null | undefined,
  targetRate = TARGET_MARKUP_RATE,
): number | null {
  if (unitCost == null || unitCost < 0) {
    return null;
  }
  return Math.round(unitCost * (1 + targetRate) * 100) / 100;
}

export function markupStatus(
  rate: number | null,
  targetRate = TARGET_MARKUP_RATE,
): MarkupStatus {
  if (rate == null) return "incomplete";
  return rate + 1e-9 >= targetRate ? "above" : "below";
}

export function formatMarkupPercent(rate: number | null): string {
  if (rate == null) return "—";
  const percent = rate * 100;
  const rounded = Math.round(percent * 10) / 10;
  const sign = rounded > 0 ? "+" : "";
  return `${sign}${rounded.toFixed(1)}%`;
}

export function buildChannelMarkup(input: {
  channel: ChannelMarkup["channel"];
  sellPrice: number | null;
  currency?: string | null;
  unitCost: number | null;
}): ChannelMarkup {
  const rate = markupRate(input.sellPrice, input.unitCost);
  return {
    channel: input.channel,
    sellPrice: input.sellPrice,
    currency: input.currency ?? null,
    markupRate: rate,
    status: markupStatus(rate),
    targetSellPrice: targetSellPrice(input.unitCost),
  };
}

export function summarizeProductMarkup(
  channels: ChannelMarkup[],
): ProductMarkupSummary {
  const priced = channels.filter((channel) => channel.sellPrice != null);
  const comparable = priced.filter((channel) => channel.markupRate != null);
  const belowCount = comparable.filter((channel) => channel.status === "below").length;
  const aboveCount = comparable.filter((channel) => channel.status === "above").length;

  let status: MarkupStatus = "incomplete";
  if (comparable.length > 0) {
    status = belowCount > 0 ? "below" : "above";
  }

  return {
    channels,
    status,
    belowCount,
    aboveCount,
    pricedCount: priced.length,
  };
}
