import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { RuntimeDeps } from "../ports";
import type { ThreadScope } from "../thread-scope";
import { buildAnnotationTools } from "./annotation-tools";
import { buildBookmarkTools } from "./bookmark-tools";
import { buildBookTextTools } from "./book-text-tools";
import { buildGraphTools } from "./graph-tools";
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
import { buildCapabilityTool } from "./capability-tools";
import { buildBookImageTools } from "./book-image-tools";
import { buildFigureTools, DRAW_FIGURE_TOOL } from "./figure-tools";
import { buildWorkspaceTools } from "./workspace-tools";
import { buildHostIOTools } from "./host-io-tools";
import { buildPluginServiceTools } from "./plugin-service-tools";
import { buildSyncTools } from "./sync-tools";
import { buildSoftwareUpdateTool } from "./software-update-tool";
import { buildFileTools } from "./file-tools";
import { buildExportDataTool } from "./export-data-tool";
import { buildWebTools } from "./web-tools";
import { buildBookContentTools } from "./book-content-tools";
import { buildBookMergeTools } from "./book-merge-tools";
import { buildShelfTools } from "./shelf-tools";
import { buildBookMetadataTools } from "./book-metadata-tools";
import { buildOnboardingTool } from "./onboarding-tool";
import type { AgentTurnState } from "./turn-state";
import { prepareHostTools } from "./tool-availability";
import { consolidateHostTools } from "./consolidate-tools";
import { TOOL_GROUPS, type ToolGroupName } from "./tool-groups";
import { createToolLoadout, loadTools, type ToolLoadout } from "./tool-loadout";

export type { AgentTurnState, SpoilerFence } from "./turn-state";
export { createAgentTurnState } from "./turn-state";

// What nearly every conversation uses: finding books, reading and searching them,
// memory, the conversation itself, the web when it is set up. Everything else
// comes in groups (tool-groups) when a task needs it, without taxing every
// request. The model-surface test holds the budget. Domain permissions still belong to the original tools.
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
  "web_search",
  "web_fetch",
  "present_web_images",
  "present_books",
  // Drawing is the one thing the agent should think of unasked, and it only does with
  // the tool in front of it: behind a group, evals show none drawn of its own accord.
  DRAW_FIGURE_TOOL,
]);
/**
 * What a book conversation holds besides: going to a place in the book, and the
 * book's spoiler protection, which the reader may turn on in the middle of a
 * sentence. Marking a passage comes with the passage (see SELECTION_GROUP).
 */
const BOOK_CORE_TOOLS = new Set(["open_book", "set_spoiler_protection"]);

/** A message with a passage attached is likely to have it marked: that group is in hand from the first request. */
const SELECTION_GROUP: ToolGroupName = "marks";

/** Load what the reader's message already points at, before the model is asked. */
export function preloadForMessage(loadout: ToolLoadout, message: { attachments?: readonly unknown[] }): void {
  if (message.attachments?.length) loadTools(loadout, TOOL_GROUPS[SELECTION_GROUP].tools);
}

/** Every host tool for a scope, before readiness and family consolidation. */
function buildHostTools(scope: ThreadScope, deps: RuntimeDeps, turnState?: AgentTurnState): AgentTool[] {
  return [
    ...(scope.kind === "global" ? [buildOnboardingTool(scope, deps)] : []),
    ...buildBookImageTools(scope, deps, turnState),
    ...buildWorkspaceTools(deps),
    ...buildHostIOTools(deps),
    ...buildPluginServiceTools(scope, deps),
    ...buildSyncTools(scope, deps),
    buildSoftwareUpdateTool(deps),
    ...buildFileTools(scope, deps),
    ...(scope.kind === "global" ? [buildExportDataTool(deps)] : []),
    ...buildWebTools(deps, turnState),
    ...buildBookContentTools(scope, deps),
    ...buildBookMergeTools(scope, deps),
    ...buildThreadTools(scope, deps),
    ...buildShelfTools(scope, deps),
    ...buildBookMetadataTools(scope, deps),
    ...buildAnnotationTools(scope, deps, turnState),
    ...buildBookmarkTools(scope, deps),
    ...buildMemoryTools(scope, deps),
    ...buildConversationTools(scope, deps),
    ...buildConversationControlTools(scope, deps),
    ...buildBookTextTools(scope, deps, turnState),
    ...buildGraphTools(scope, deps, turnState),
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
