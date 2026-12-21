/**
 * Where imported fonts' files stand, for the font picker stories. The pickers
 * read the sync status from the scheduler and the undecryptable files from
 * font hydration, both module singletons; `.storybook/preview.ts` mocks those
 * modules in spy mode and a story installs the state it shows here (the spies
 * are restored after each story).
 *
 * This is story-only support code; nothing in the product imports it.
 */
import { mocked } from "storybook/test";
import type { SyncStatusSnapshot } from "../platform/sync/sync-scheduler";
import { getUndecodableFonts } from "../platform/sync/font-hydrator";
import { getSyncStatusSnapshot } from "../platform/sync/sync-scheduler";
import { idle } from "../features/sync/components/sync.fixtures";

export function installStoryFontDownloads({
  status = idle,
  undecodable = [],
}: {
  status?: SyncStatusSnapshot;
  undecodable?: string[];
} = {}): void {
  mocked(getSyncStatusSnapshot).mockReturnValue(status);
  mocked(getUndecodableFonts).mockReturnValue(new Set(undecodable));
}
