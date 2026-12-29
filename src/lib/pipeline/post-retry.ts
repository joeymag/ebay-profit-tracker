export const QUICKBOOKS_POST_ATTEMPTS = 3;

export type PostedJournalRef = { Id: string; DocNumber?: string };

export type PostRetryDeps = {
  findJournalEntryByDocNumber: (
    docNumber: string,
  ) => Promise<PostedJournalRef | null>;
  isAlreadyPosted: () => Promise<boolean>;
  createJournal: () => Promise<PostedJournalRef>;
  recordPosted: (journal: PostedJournalRef) => Promise<void>;
  wait?: (ms: number) => Promise<void>;
};

export type PostRetryResult =
  | { ok: true; journal: PostedJournalRef; attempts: number; skippedDuplicate: boolean }
  | { ok: false; attempts: number; error: string };

function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message;
  return "QuickBooks post failed.";
}

export async function postJournalWithRetry(
  docNumber: string,
  deps: PostRetryDeps,
): Promise<PostRetryResult> {
  const wait = deps.wait ?? waitMs;
  let lastError = "QuickBooks post failed.";

  for (let attempt = 1; attempt <= QUICKBOOKS_POST_ATTEMPTS; attempt += 1) {
    const existing = await deps.findJournalEntryByDocNumber(docNumber);
    if (existing) {
      await deps.recordPosted(existing);
      return {
        ok: true,
        journal: existing,
        attempts: attempt,
        skippedDuplicate: true,
      };
    }
    if (await deps.isAlreadyPosted()) {
      return {
        ok: true,
        journal: { Id: "already-posted", DocNumber: docNumber },
        attempts: attempt,
        skippedDuplicate: true,
      };
    }

    try {
      const created = await deps.createJournal();
      await deps.recordPosted(created);
      return {
        ok: true,
        journal: created,
        attempts: attempt,
        skippedDuplicate: false,
      };
    } catch (error) {
      lastError = errorMessage(error);
      const afterFailure = await deps.findJournalEntryByDocNumber(docNumber);
      if (afterFailure) {
        await deps.recordPosted(afterFailure);
        return {
          ok: true,
          journal: afterFailure,
          attempts: attempt,
          skippedDuplicate: true,
        };
      }
      if (await deps.isAlreadyPosted()) {
        return {
          ok: true,
          journal: { Id: "already-posted", DocNumber: docNumber },
          attempts: attempt,
          skippedDuplicate: true,
        };
      }
      if (attempt < QUICKBOOKS_POST_ATTEMPTS) {
        await wait(250 * 2 ** (attempt - 1));
      }
    }
  }

  return { ok: false, attempts: QUICKBOOKS_POST_ATTEMPTS, error: lastError };
}
