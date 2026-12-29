/**
 * The sync feature's public surface for other features (see the
 * `features-via-public-index` dependency rule).
 */

// App-level: the header's indicator while a sync runs.
export { SyncIndicator } from "./components/SyncIndicator";
// Settings → Data & Sync and a transport's plugin page: the live status, the
// outbox backlogs, the moving book, the words for them, and when a run has
// gone on long enough to speak of.
export {
  useSyncBacklog,
  useSyncBookBacklog,
  useSyncStatus,
  type BacklogRead,
  type SyncBacklog,
  type SyncBookBacklogRow,
} from "./hooks/useSyncStatus";
export { bookIdFromBlobKey, useBlobBookTitle } from "./hooks/useBlobBookTitle";
export { useSyncIndicatorVisible } from "./hooks/useSyncIndicatorVisible";
export { syncCycleFraction, syncMoving } from "./lib/sync-progress";
export { movingBookText, pendingText, syncPhaseText, waitingText } from "./lib/sync-progress-text";
