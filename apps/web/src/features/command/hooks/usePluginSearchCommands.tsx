import { useCallback, useMemo } from "react";
import { useAtomValue } from "jotai";
import type { PluginSearchResult } from "@read-aware/plugin-types";
import { renderPluginIcon, runPluginContribution } from "@/features/plugins";
import {
  actionEnabled,
  actionVisible,
  searchSourcesAtom,
  type RegisteredSearchSource,
} from "@/features/plugins/runtime";
import { describeError, type ErrorDescription } from "@/i18n";
import { contributionText } from "@/i18n/plugin-text";
import { createLogger } from "@/platform/logger";
import type { CommandItem } from "../lib/build-commands";
import { useSettledSearch } from "./useSettledSearch";

const log = createLogger("command-plugins");

/** Of each source. */
const LIMIT = 10;
/** A source that has not answered by then does without: the search goes on. */
const PATIENCE_MS = 4_000;

type Found = {
  groups: { source: RegisteredSearchSource; results: PluginSearchResult[] }[];
  failure: ErrorDescription | null;
};

async function ask(source: RegisteredSearchSource, query: string): Promise<PluginSearchResult[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<PluginSearchResult[]>((resolve) => {
    timer = setTimeout(() => {
      log.warn(`"${source.key}" had not answered a search in time`);
      resolve([]);
    }, PATIENCE_MS);
  });
  try {
    return await Promise.race([source.search({ query, limit: LIMIT }), late]);
  } finally {
    clearTimeout(timer);
  }
}

const reportFailure = (error: unknown) => log.warn("searching what plugins keep failed", error);

/**
 * What plugins keep that matches the search (`ctx.contributions.searchSources`),
 * each source under its own title. One that fails does not take the others'
 * answers with it; the failure is told beside them.
 */
export function usePluginSearchCommands(
  active: boolean,
  query: string,
): { items: CommandItem[]; pending: boolean; failure: ErrorDescription | null } {
  const registered = useAtomValue(searchSourcesAtom);
  const sources = useMemo(
    () => registered.filter((source) => actionVisible(source) && actionEnabled(source)),
    [registered],
  );
  const search = useCallback(
    async (text: string): Promise<Found> => {
      const answers = await Promise.allSettled(sources.map((source) => ask(source, text)));
      let failure: ErrorDescription | null = null;
      const groups = answers.flatMap((answer, index) => {
        const source = sources[index]!;
        if (answer.status === "fulfilled") return [{ source, results: answer.value }];
        log.warn(`"${source.key}" could not search`, answer.reason);
        failure ??= describeError(answer.reason);
        return [];
      });
      return { groups, failure };
    },
    [sources],
  );
  const { found, pending, failure } = useSettledSearch(
    active && sources.length ? query.trim() : "",
    search,
    reportFailure,
  );

  const items = useMemo(
    () =>
      (found?.groups ?? []).flatMap(({ source, results }) =>
        results.map(
          ({ id, title, detail, icon }): CommandItem => ({
            id: `found-${source.key}-${id}`,
            kind: "found",
            group: `found:${source.key}`,
            groupLabel: contributionText(source.title),
            title,
            subtitle: detail,
            icon: renderPluginIcon(icon ?? source.icon, 16),
            perform: () =>
              runPluginContribution(source.pluginId, source.pluginName, () => source.open({ id }), {
                owner: source.search,
              }),
          }),
        ),
      ),
    [found],
  );
  return { items, pending, failure: failure ?? found?.failure ?? null };
}
