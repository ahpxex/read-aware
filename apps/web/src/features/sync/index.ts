/**
 * The sync feature's public surface for other features (see the
 * `features-via-public-index` dependency rule).
 */

// App-level: the header's indicator while a sync runs.
export { SyncIndicator } from "./components/SyncIndicator";
// Settings → Data & Sync and a transport's plugin page: the live status, the
// outbox backlogs, the moving book and the words for them.
export {
  useSyncBacklog,
  useSyncBookBacklog,
  useSyncStatus,
  type BacklogRead,
  type SyncBacklog,
  type SyncBookBacklogRow,
} from "./hooks/useSyncStatus";
export { useBlobBookTitle } from "./hooks/useBlobBookTitle";
export { syncCycleFraction, syncMoving } from "./lib/sync-progress";
export { movingBookText, pendingText, waitingText } from "./lib/sync-progress-text";
