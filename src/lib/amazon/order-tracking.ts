import { amazonFetch, AmazonApiError } from "@/lib/amazon/client";

export type AmazonOrderTracking = {
  trackingNumbers: string[];
  carrier: string | null;
};

type PackageNode = {
  carrier?: string;
  trackingNumber?: string;
  packageStatus?: {
    carrier?: string;
    trackingNumber?: string;
  };
};

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function packagesFrom(payload: unknown): PackageNode[] {
  if (!payload || typeof payload !== "object") return [];
  const record = payload as {
    order?: { packages?: PackageNode[] };
    packages?: PackageNode[];
  };
  return record.order?.packages ?? record.packages ?? [];
}

/**
 * Tracking from Amazon Buy Shipping / merchant-fulfilled packages.
 * Orders API 2026-01-01 `includedData=PACKAGES`.
 */
export async function fetchAmazonOrderTracking(
  amazonOrderId: string,
): Promise<AmazonOrderTracking> {
  const orderId = amazonOrderId.trim();
  if (!orderId) return { trackingNumbers: [], carrier: null };

  const data = await amazonFetch<unknown>({
    path: `/orders/2026-01-01/orders/${encodeURIComponent(orderId)}`,
    query: { includedData: "PACKAGES" },
  });

  const numbers: string[] = [];
  let carrier: string | null = null;
  for (const pkg of packagesFrom(data)) {
    const number =
      text(pkg.trackingNumber) ?? text(pkg.packageStatus?.trackingNumber);
    if (number && !numbers.includes(number)) numbers.push(number);
    carrier =
      carrier ?? text(pkg.carrier) ?? text(pkg.packageStatus?.carrier);
  }

  return { trackingNumbers: numbers, carrier };
}

export function isAmazonTrackingUnavailable(error: unknown): boolean {
  return (
    error instanceof AmazonApiError &&
    (error.status === 403 || error.status === 404)
  );
}
