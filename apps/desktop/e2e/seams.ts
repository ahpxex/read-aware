/**
 * The app's own functions as the page of an isolated instance offers them to
 * tests (apps/web/src/platform/test-seams.ts), for what no click does.
 */
import type { App } from "@ahpx/understudy";

/** A change as the app's domain commits it: an event type and its payload. */
export interface DomainDraft {
  type: string;
  payload: Record<string, unknown>;
}

interface TestSeams {
  commitDomainEvents(...drafts: DomainDraft[]): Promise<unknown>;
  localKV: { setItemAfterBackup(key: string, value: string): void; getItem(key: string): string | null };
}

type SeamsPage = { __readawareTestSeams: TestSeams };

/**
 * Commits changes on a device through the app's own domain seam, one by one,
 * as its commands do: the native side validates each as a local write, stamps
 * it and queues it for sync. A refused change throws.
 */
export async function commitDrafts(app: App, drafts: DomainDraft[], options: { timeout: number }): Promise<void> {
  await app.evaluate(
    async (drafts) => {
      const { commitDomainEvents } = (globalThis as unknown as SeamsPage).__readawareTestSeams;
      for (const draft of drafts) await commitDomainEvents(draft);
    },
    drafts,
    options,
  );
}

/**
 * Commits a long history in batches, each one transaction: for a library that
 * has seen years of reading, where only what it holds in the end matters.
 */
export async function commitHistory(app: App, drafts: DomainDraft[], batch = 500): Promise<void> {
  for (let at = 0; at < drafts.length; at += batch) {
    await app.evaluate(
      async (drafts) => {
        await (globalThis as unknown as SeamsPage).__readawareTestSeams.commitDomainEvents(...drafts);
      },
      drafts.slice(at, at + batch),
      { timeout: 60_000 },
    );
  }
}

/**
 * Writes a device setting as background work does, held back while a backup
 * is under review, and returns what the store reads back half a second later.
 */
export function writeSettingInBackground(app: App, key: string, value: string): Promise<string | null> {
  return app.evaluate(
    async ({ key, value }) => {
      const { localKV } = (globalThis as unknown as SeamsPage).__readawareTestSeams;
      localKV.setItemAfterBackup(key, value);
      await new Promise((resolve) => setTimeout(resolve, 500));
      return localKV.getItem(key);
    },
    { key, value },
  );
}
