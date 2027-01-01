/** RuntimeDeps 装配：全部端口都接产品存储。 */
import type { RuntimeDeps } from "@read-aware/agent";
import { createLogger } from "@/platform/logger";
import { hostIO } from "@/services/host-io";
import { hostSync } from "@/services/sync";
import { hostMaintenance } from "@/services/maintenance";
import { agentResources } from "@/services/resources";
import { createConversationsDomain } from "@/domain/conversations";
import { workspace } from "@/services/workspace";
import {
  getPluginAgentContext,
  getPluginAgentTools,
  getPluginMemoryCandidates,
} from "@/features/plugins/runtime/plugin-tools";
import { createAnnotationsPort } from "./annotations-port";
import { createBookmarksPort } from "./bookmarks-port";
import { createBookMemoryPort } from "./book-memory-port";
import { createBookTextPort } from "./book-text-port";
import { createConversationPort } from "./conversation-port";
import { createLibraryPort } from "./library-port";
import { createMemoryPort } from "./memory-port";
import { createProfilePort } from "./profile-port";
import { createReaderPort } from "./reader-port";
import { createSettingsPort } from "./settings-port";
import { createUserInteractionPort } from "./user-interaction-port";
import { downloadResource } from "./download-port";
import { agentWeb } from "./web-port";
import { exportAllData } from "@/platform/data-export";
import { chatImagePort } from "@/features/ai/lib/chat-image";
import { memoryPolicy } from "../memory-policy";
import { inspectMemory, mutateMemory } from "@/domain/memory-management";
import {
  inspectBookClassification,
  changeBookClassification,
  setBookSpoilerProtection,
} from "@/domain/book-classification";
import { queryEntities } from "@/domain/entity-registry";
import { identityConsolidationPort } from "@/domain/identity-consolidation";
import { pluginServices } from "@/features/plugins/runtime/plugin-services";

export { GLOBAL_CONVERSATION_ID } from "./conversation-port";

export function buildRuntimeDeps(): RuntimeDeps {
  const conversations = createConversationsDomain("agent");
  const interactions = createUserInteractionPort();
  return {
    sync: hostSync,
    maintenance: hostMaintenance,
    resources: agentResources,
    downloadResource,
    exportData: exportAllData,
    web: agentWeb,
    images: chatImagePort,
    conversationControl: {
      listThreads: conversations.queries.listThreads,
      createThread: conversations.commands.createThread,
      selectThread: conversations.commands.selectThread,
      clear: conversations.commands.clear,
    },
    hostIO,
    pluginServices: {
      list: async (scope, query, signal) => {
        signal?.throwIfAborted();
        return pluginServices.listForAgent(scope, query);
      },
      call: (scope, request, authorize, signal) => pluginServices.delegate(scope, request, authorize, signal),
    },
    bookClassification: {
      inspect: inspectBookClassification,
      change: (input, signal) => changeBookClassification(input, "agent", signal),
      setSpoilerProtection: (bookId, enabled, signal) => setBookSpoilerProtection(bookId, enabled, "agent", signal),
    },
    memoryManagement: { inspect: inspectMemory, mutate: (input, signal) => mutateMemory(input, "agent", signal) },
    workspace: {
      navigate: (target, signal) => workspace.navigate(target, undefined, signal, true, undefined, "agent"),
    },
    memoryPolicy,
    library: createLibraryPort(),
    annotations: createAnnotationsPort(),
    bookmarks: createBookmarksPort(),
    reader: createReaderPort(),
    interactions,
    conversations: createConversationPort(),
    profile: createProfilePort(),
    entityRegistry: { query: queryEntities },
    identityConsolidation: identityConsolidationPort,
    memory: createMemoryPort(),
    bookText: createBookTextPort(),
    bookMemory: createBookMemoryPort(),
    settings: createSettingsPort(),
    log: createLogger("agent"),
    extraTools: (scope) => getPluginAgentTools(scope, interactions),
    extraContext: getPluginAgentContext,
    extraMemoryCandidates: getPluginMemoryCandidates,
  };
}
