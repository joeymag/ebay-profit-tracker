import Link from "next/link";

import { cn } from "@/lib/utils";

export type MarkupFilter =
  | "all"
  | "below"
  | "above"
  | "incomplete"
  | "sold-below";

const FILTERS: Array<{ id: MarkupFilter; label: string }> = [
  { id: "all", label: "All" },
  { id: "sold-below", label: "Sold below 40% (30d)" },
  { id: "below", label: "Listing below 40%" },
  { id: "above", label: "Listing above 40%" },
  { id: "incomplete", label: "Need cost/price" },
];

export function MarkupFilterBar({
  active,
  query,
  counts,
}: {
  active: MarkupFilter;
  query: string;
  counts: Record<MarkupFilter, number>;
}) {
  return (
    <div className="flex flex-wrap gap-2">
      {FILTERS.map((filter) => {
        const params = new URLSearchParams();
        if (query) params.set("q", query);
        if (filter.id !== "all") params.set("markup", filter.id);
        const href = params.toString() ? `/products?${params}` : "/products";
        const selected = active === filter.id;

        return (
          <Link
            key={filter.id}
            href={href}
            className={cn(
              "rounded-lg border px-3 py-1.5 text-sm transition-colors",
              selected
                ? "border-primary bg-primary/10 text-foreground"
                : "border-border/70 text-muted-foreground hover:bg-muted/50",
            )}
          >
            {filter.label}
            <span className="ml-1.5 tabular-nums opacity-70">
              {counts[filter.id].toLocaleString("en-GB")}
            </span>
          </Link>
        );
      })}
    </div>
  );
}
