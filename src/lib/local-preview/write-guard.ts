const MARKETPLACE_HOST_MARKERS = [
  "myshopify.com",
  "shopify.com",
  "ebay.com",
  "ebay.co.uk",
  "sellingpartnerapi",
  "amazon.com",
  "amazon.co.uk",
  "kuajingmaihuo.com",
  "temu.com",
  "intuit.com",
  "quickbooks",
];

export const LOCAL_PREVIEW_WRITE_BLOCK_MESSAGE =
  "Local preview blocks writes. Nothing was saved to the database or sent to Shopify, eBay, Amazon, Temu, or QuickBooks.";

/**
 * Local runs must not change live data. Vercel production/preview deploys are
 * unaffected. Set LOCAL_PREVIEW_ALLOW_WRITES=1 only when a local write is
 * explicitly intended.
 */
export function isLocalPreviewWriteBlocked(): boolean {
  if (process.env.LOCAL_PREVIEW_ALLOW_WRITES === "1") {
    return false;
  }
  if (process.env.LOCAL_PREVIEW_BLOCK_WRITES === "1") {
    return true;
  }
  if (process.env.VERCEL) {
    return false;
  }
  return true;
}

export function assertLocalPreviewWritesAllowed(action: string): void {
  if (!isLocalPreviewWriteBlocked()) {
    return;
  }
  throw new Error(`${LOCAL_PREVIEW_WRITE_BLOCK_MESSAGE} Blocked: ${action}.`);
}

function hostnameOf(input: RequestInfo | URL): string {
  try {
    if (typeof input === "string") {
      return new URL(input).hostname.toLowerCase();
    }
    if (input instanceof URL) {
      return input.hostname.toLowerCase();
    }
    return new URL(input.url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

function isMarketplaceHost(hostname: string): boolean {
  return MARKETPLACE_HOST_MARKERS.some((marker) => hostname.includes(marker));
}

let fetchGuardInstalled = false;

export function installLocalPreviewFetchGuard(): void {
  if (fetchGuardInstalled || !isLocalPreviewWriteBlocked()) {
    return;
  }
  fetchGuardInstalled = true;

  const originalFetch = globalThis.fetch.bind(globalThis);
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const hostname = hostnameOf(input);
    if (hostname && isMarketplaceHost(hostname)) {
      throw new Error(
        `${LOCAL_PREVIEW_WRITE_BLOCK_MESSAGE} Blocked marketplace call to ${hostname}.`,
      );
    }
    return originalFetch(input, init);
  }) as typeof fetch;
}

type QueryBuilder = {
  insert: (...args: unknown[]) => QueryBuilder;
  update: (...args: unknown[]) => QueryBuilder;
  upsert: (...args: unknown[]) => QueryBuilder;
  delete: (...args: unknown[]) => QueryBuilder;
};

function wrapQueryBuilder<T extends QueryBuilder>(builder: T): T {
  return new Proxy(builder, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (
        prop === "insert" ||
        prop === "update" ||
        prop === "upsert" ||
        prop === "delete"
      ) {
        return (...args: unknown[]) => {
          assertLocalPreviewWritesAllowed(`database ${String(prop)}`);
          const next = (value as (...inner: unknown[]) => QueryBuilder).apply(
            target,
            args,
          );
          return wrapQueryBuilder(next);
        };
      }
      if (typeof value === "function") {
        return (value as (...inner: unknown[]) => unknown).bind(target);
      }
      return value;
    },
  });
}

export function wrapSupabaseClientForLocalPreview<T extends object>(client: T): T {
  if (!isLocalPreviewWriteBlocked()) {
    return client;
  }

  return new Proxy(client, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (prop === "from" && typeof value === "function") {
        return (...args: unknown[]) => {
          const builder = (value as (...inner: unknown[]) => QueryBuilder).apply(
            target,
            args,
          );
          return wrapQueryBuilder(builder);
        };
      }
      if (prop === "rpc" && typeof value === "function") {
        return (...args: unknown[]) => {
          assertLocalPreviewWritesAllowed("database rpc");
          return (value as (...inner: unknown[]) => unknown).apply(target, args);
        };
      }
      return value;
    },
  });
}
