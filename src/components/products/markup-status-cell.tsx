import { formatMoney } from "@/lib/format";
import {
  formatMarkupPercent,
  type ChannelMarkup,
  type MarkupStatus,
  type ProductMarkupSummary,
} from "@/lib/products/markup";
import { cn } from "@/lib/utils";

function statusClass(status: MarkupStatus): string {
  if (status === "above") {
    return "text-emerald-700 dark:text-emerald-400";
  }
  if (status === "below") {
    return "text-red-700 dark:text-red-400";
  }
  return "text-muted-foreground";
}

function statusLabel(status: MarkupStatus): string {
  if (status === "above") return "Above 40%";
  if (status === "below") return "Below 40%";
  return "Need cost/price";
}

function channelLine(channel: ChannelMarkup) {
  if (channel.sellPrice == null) {
    return (
      <p key={channel.channel} className="text-xs text-muted-foreground">
        {channel.channel}: —
      </p>
    );
  }

  const currency = channel.currency || "GBP";
  return (
    <p key={channel.channel} className="text-xs">
      <span className="text-muted-foreground">{channel.channel}: </span>
      <span className="tabular-nums">{formatMoney(channel.sellPrice, currency)}</span>
      {" · "}
      <span className={cn("tabular-nums font-medium", statusClass(channel.status))}>
        {formatMarkupPercent(channel.markupRate)}
      </span>
      {channel.status === "below" && channel.targetSellPrice != null ? (
        <span className="text-muted-foreground">
          {" "}
          (need {formatMoney(channel.targetSellPrice, currency)})
        </span>
      ) : null}
    </p>
  );
}

export function MarkupStatusCell({
  summary,
}: {
  summary: ProductMarkupSummary;
}) {
  const shown = summary.channels.filter((channel) => channel.sellPrice != null);
  if (shown.length === 0) {
    return <span className="text-sm text-muted-foreground">No sell price</span>;
  }

  return (
    <div className="space-y-1">
      <p className={cn("text-sm font-medium", statusClass(summary.status))}>
        {statusLabel(summary.status)}
      </p>
      {shown.map(channelLine)}
    </div>
  );
}
