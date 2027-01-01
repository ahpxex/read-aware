import { graphRequest, memoryWithRevision, scopePluginMemory } from "../plugin-scoped-memory";
import { AppError, canUseHostService } from "@read-aware/core";
import type { PluginContext } from "@/features/plugins/lib/plugin-types";
import type { PluginActorKit } from "./kit";

/** The memory domain, scoped to the book grant when restricted. */
export function installMemoryDomain(kit: PluginActorKit, ctx: PluginContext): void {
  const { permissions, lifecycle, objectAccess, domain, track, callSignal } = kit;
  if (domain.memory) {
    const memory = domain.memory;
    ctx.domains.memory = {
      queries: {
        profile: memory.queries.profile,
        get: async (id) => memoryWithRevision(await memory.queries.inspect(id)),
        search: memory.queries.search,
        page: memory.queries.page,
        bookGraph: memory.queries.bookGraph,
      },
      events: { observe: (query, handler) => track(() => ({ dispose: memory.events.observe(query, handler) })) },
      ...(memory.commands
        ? {
            commands: {
              mutate: (input) => {
                lifecycle.assertActive("domains.memory.commands.mutate");
                return memory.commands!.mutate(input);
              },
              buildGraph: (bookId, input, options) => {
                lifecycle.assertActive("domains.memory.commands.buildGraph");
                if (!canUseHostService("llm", permissions))
                  throw new AppError("memory/forbidden", "Graph generation requires service:llm");
                const request = graphRequest(input);
                return memory.commands!.buildGraph(bookId, request.mode, request.options, callSignal(options));
              },
            },
          }
        : {}),
    };
  }

  if (objectAccess.restricted && domain.memory) {
    ctx.domains.memory = scopePluginMemory(
      domain.memory,
      objectAccess,
      lifecycle,
      canUseHostService("llm", permissions),
    );
  }
}
