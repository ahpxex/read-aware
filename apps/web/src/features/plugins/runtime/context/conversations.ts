import { stampEventCause } from "@/platform/domain-actor";
import { scopePluginConversations } from "../plugin-scoped-conversations";
import type { PluginContext } from "@/features/plugins/lib/plugin-types";
import { readingRuntime } from "@/domain/reading-runtime";
import type { PluginActorKit } from "./kit";

/** The conversations domain, scoped to the book grant when restricted. */
export function installConversationsDomain(kit: PluginActorKit, ctx: PluginContext): void {
  const { lifecycle, currentBook, objectAccess, operationActor, domain, track, trackedOn } = kit;
  if (domain.conversations) {
    ctx.domains.conversations = {
      queries: {
        getBookThread: domain.conversations.queries.getBookThread,
        listThreads: domain.conversations.queries.listThreads,
        getThread: domain.conversations.queries.getThread,
        runtime: () =>
          lifecycle.read("conversations.runtime", async () => {
            const { selectedGlobalThreadId, sessions } = await domain.conversations!.queries.runtime();
            return { selectedGlobalThreadId, sessions };
          }),
      },
      events: {
        observeInvalidation: (handler) =>
          track(() => ({ dispose: domain.conversations!.events.observeInvalidation(handler) })),
        subscribe: trackedOn(domain.conversations.events.subscribe),
      },
      ...(domain.conversations.commands
        ? {
            commands: {
              requestTurn: (request: import("@read-aware/core").ConversationTurnRequest) => {
                lifecycle.assertActive("conversations.requestTurn");
                return domain.conversations!.commands!.requestTurn(request, lifecycle.signal);
              },
              createThread: () => {
                lifecycle.assertActive("conversations.createThread");
                return domain.conversations!.commands!.createThread(lifecycle.signal);
              },
              selectThread: (id: string) => {
                lifecycle.assertActive("conversations.selectThread");
                return domain.conversations!.commands!.selectThread(id, lifecycle.signal);
              },
              stop: (target: import("@read-aware/core").ConversationTarget) => {
                lifecycle.assertActive("conversations.stop");
                return domain.conversations!.commands!.stop(target, lifecycle.signal);
              },
            },
          }
        : {}),
    };
  }

  if (objectAccess.restricted && domain.conversations) {
    ctx.domains.conversations = scopePluginConversations(
      domain.conversations,
      objectAccess,
      lifecycle,
      {
        current: () => currentBook(),
        observe: (handler) => {
          let initial = true;
          return readingRuntime.observe((snapshot) => {
            const source = initial ? stampEventCause({}, operationActor) : snapshot;
            initial = false;
            return handler(source);
          });
        },
      },
      operationActor,
    );
  }
}
