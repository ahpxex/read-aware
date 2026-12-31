import { buildDurableJobTools } from "./durable-job-tools";
import { buildChangeTools } from "./change-tools";
import { buildTransactionTools } from "./transaction-tools";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { RuntimeDeps } from "../ports";
import type { ThreadScope } from "../thread-scope";
import { buildAnnotationTools } from "./annotation-tools";
import { buildBookmarkTools } from "./bookmark-tools";
import { buildBookTextTools } from "./book-text-tools";
import { buildGraphTools } from "./graph-tools";
import { buildBookGraphTaskTool } from "./book-graph-task-tool";
import { buildConversationTools } from "./conversation-tools";
import { buildConversationControlTools } from "./conversation-control-tools";
import { buildInteractionTools } from "./interaction-tools";
import { buildSpoilerAccessTools, buildSpoilerProtectionTools, SPOILER_ACCESS_TOOL } from "./spoiler-access";
import { buildThreadTools } from "./library-tools";
import { buildMemoryTools } from "./memory-tools";
import { buildPresentTools } from "./present-tools";
import { buildReaderTools } from "./reader-tools";
import { buildNavigationTools } from "./navigation-tools";
import { buildReferenceTools } from "./reference-tools";
import { buildSettingsTools } from "./settings-tools";
import { buildEnvironmentTools } from "./environment-tools";
import { buildOperationAvailabilityTools } from "./operation-availability-tools";
import { buildCapabilityTool } from "./capability-tools";
import { buildWindowTools } from "./window-tools";
import { buildImageViewerTools } from "./image-viewer-tools";
import { buildBookImageTools } from "./book-image-tools";
import { buildFigureTools, DRAW_FIGURE_TOOL } from "./figure-tools";
import { buildWorkspaceTools } from "./workspace-tools";
import { buildHostCommandTools } from "./host-command-tools";
import { buildHostIOTools } from "./host-io-tools";
import { buildPluginServiceTools } from "./plugin-service-tools";
import { buildSyncTools } from "./sync-tools";
import { buildMaintenanceTools } from "./maintenance-tools";
import { buildResourceTools } from "./resource-tools";
import { buildDownloadTools } from "./download-tools";
import { buildWebTools } from "./web-tools";
import { buildEnrichmentTools } from "./enrichment-tools";
import { buildBookContentTools } from "./book-content-tools";
import { buildBookMergeTools } from "./book-merge-tools";
import { buildScheduleTools } from "./schedule-tools";
import { buildShelfTools } from "./shelf-tools";
import { buildBookMetadataTools } from "./book-metadata-tools";
import { buildReadingAiTools } from "./reading-ai-tools";
import { buildContextBundleTools } from "./context-bundle-tools";
import { buildOnboardingTool } from "./onboarding-tool";
import type { AgentTurnState } from "./turn-state";
import { prepareHostTools } from "./tool-availability";
import { consolidateHostTools } from "./consolidate-tools";
import { createToolLoadout, loadTools } from "./tool-loadout";

export type { AgentTurnState, SpoilerFence } from "./turn-state";
export { createAgentTurnState } from "./turn-state";

// New host/plugin capabilities remain discoverable without taxing every reading
// request. Changes here require the model-surface budget test, not a count of the
// entire host catalog. Domain permissions still belong to the original tools.
const CORE_TOOLS = new Set([
  "get_host_capabilities",
  "ask_user",
  // Offered only while the turn's book is spoiler-protected; it must not hide behind discovery.
  SPOILER_ACCESS_TOOL,
  "list_books",
  "get_book_overview",
  "query_conversation",
  "get_annotations",
  "get_toc",
  "read_chapter",
  "search_book_text",
  "query_book_graph",
  "search_memory",
  "remember",
  "get_user_profile",
  "get_settings",
  "get_setting_options",
  "update_settings",
  "web_search",
  "web_fetch",
  "present_web_images",
  "present_books",
  DRAW_FIGURE_TOOL,
  "open_book",
]);
/**
 * What a reader does in a book, offered without discovery: mark a passage,
 * correct or annotate a mark, keep a place, check what the reader sees, and
 * set the book's spoiler protection when asked.
 */
const BOOK_CORE_TOOLS = new Set([
  "create_annotation",
  "apply_annotation_changes",
  "save_bookmark",
  "get_reading_session",
  "set_spoiler_protection",
]);

/** Every host tool for a scope, before readiness and family consolidation. */
function buildHostTools(scope: ThreadScope, deps: RuntimeDeps, turnState?: AgentTurnState): AgentTool[] {
  return [
    ...(scope.kind === "global" ? [buildOnboardingTool(scope, deps)] : []),
    ...(scope.kind === "global" ? buildReadingAiTools(scope, deps) : []),
    ...buildEnvironmentTools(deps),
    ...buildOperationAvailabilityTools(deps, scope),
    ...buildWindowTools(deps),
    ...buildImageViewerTools(scope, deps),
    ...buildBookImageTools(scope, deps, turnState),
    ...buildWorkspaceTools(deps),
    ...buildHostCommandTools(deps),
    ...buildHostIOTools(deps),
    ...buildPluginServiceTools(scope, deps),
    ...buildTransactionTools(scope, deps),
    ...buildDurableJobTools(scope, deps),
    ...buildChangeTools(scope, deps),
    ...buildSyncTools(scope, deps),
    ...buildMaintenanceTools(deps),
    ...buildResourceTools(scope, deps),
    ...buildDownloadTools(scope, deps),
    ...buildWebTools(deps, turnState),
    ...buildEnrichmentTools(scope, deps),
    ...buildBookContentTools(scope, deps),
    ...buildBookMergeTools(scope, deps),
    ...buildScheduleTools(scope, deps),
    ...buildThreadTools(scope, deps),
    ...buildShelfTools(scope, deps),
    ...buildBookMetadataTools(scope, deps),
    ...buildAnnotationTools(scope, deps, turnState),
    ...buildBookmarkTools(scope, deps),
    ...buildMemoryTools(scope, deps),
    ...buildContextBundleTools(scope, deps),
    ...buildConversationTools(scope, deps),
    ...buildConversationControlTools(scope, deps),
    ...buildBookTextTools(scope, deps, turnState),
    ...buildGraphTools(scope, deps, turnState),
    buildBookGraphTaskTool(scope, deps),
    ...(scope.kind === "global" ? buildPresentTools(deps, turnState) : []),
    ...buildFigureTools(scope, deps, turnState),
    ...buildReaderTools(scope, deps, turnState),
    ...buildNavigationTools(scope, deps, turnState),
    ...buildReferenceTools(scope, deps, turnState),
    ...buildInteractionTools(scope, deps),
    ...buildSpoilerAccessTools(scope, deps, turnState),
    ...buildSpoilerProtectionTools(scope, deps, turnState),
    ...buildSettingsTools(scope, deps),
  ];
}

/** One authoritative scope/availability policy; full catalog for host callers,
 * compact projection for the model. Both execute the same guarded tools. */
export function buildAgentTools(
  scope: ThreadScope,
  deps: RuntimeDeps,
  turnState?: AgentTurnState,
  modelFacing = false,
): AgentTool[] {
  const hostTools = buildHostTools(scope, deps, turnState);
  const extensions = deps.extraTools?.(scope) ?? [];
  const prepared = consolidateHostTools(prepareHostTools(hostTools, scope, deps, turnState).all);
  const loadout = turnState?.loadout ?? createToolLoadout();
  const core = (name: string) => CORE_TOOLS.has(name) || (scope.kind === "book" && BOOK_CORE_TOOLS.has(name));
  const discover = modelFacing
    ? (names: string[]) =>
        loadTools(
          loadout,
          names.filter((name) => !core(name)),
        )
    : undefined;
  // Built after the others because it lists them; it takes the same host path.
  // A book conversation has no shelf-wide tools. Discovery names them as withheld
  // rather than returning nothing, so the model stops searching for them. Only
  // their metadata is read; nothing here is callable from this scope.
  const elsewhere =
    scope.kind === "book"
      ? () => {
          const here = new Set(prepared.all.map((tool) => tool.name));
          const global: ThreadScope = { kind: "global", threadId: "capability-catalog" };
          return consolidateHostTools(prepareHostTools(buildHostTools(global, deps), global, deps).all).all.filter(
            (tool) => !here.has(tool.name),
          );
        }
      : undefined;
  const [catalog] = prepareHostTools(
    [buildCapabilityTool(scope, prepared.enabled, extensions, prepared.all, discover, elsewhere)],
    scope,
    deps,
    turnState,
  ).all;
  return [...prepared.enabled, catalog, ...extensions].filter(
    (tool) => !modelFacing || core(tool.name) || loadout.loaded.has(tool.name),
  );
}

export function buildModelTools(scope: ThreadScope, deps: RuntimeDeps, state: AgentTurnState): AgentTool[] {
  return buildAgentTools(scope, deps, state, true);
}
