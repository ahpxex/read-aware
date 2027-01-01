/**
 * What a page that shows books is looking at, as a plugin's block on it is told
 * and may change it. The page gives both to what stands on it
 * (`PluginPageContext`); a change comes as the answer of an action.
 */
import { SHELF_FILTERS } from "@read-aware/core";
import { createContext, useContext } from "react";
import type { PluginBookFilter, PluginBooksScope, PluginBooksScopeChange } from "./plugin-types";
import { invalidInput } from "./contribution-input";

const GROUPS = ["none", "status", "author", "format"];
const ORDERS: readonly PluginBooksScope["order"][] = ["recent", "added", "title", "author", "progress"];
const PLUGIN_KEY = /^[^:\s]+:[^:\s]+$/;
const MAX_GROUPINGS = 32;
const MAX_GROUPS = 5_000;

export type PluginPage = {
  scope: PluginBooksScope;
  change(change: PluginBooksScopeChange): void;
};

/** The page a plugin's view stands on, where it has a scope; null anywhere else. */
export const PluginPageContext = createContext<PluginPage | null>(null);
export const usePluginPage = (): PluginPage | null => useContext(PluginPageContext);

function filterOf(value: unknown): PluginBookFilter {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw invalidInput("A book filter must be an object");
  const entries = Object.entries(value);
  if (entries.length > MAX_GROUPINGS) throw invalidInput(`A book filter names at most ${MAX_GROUPINGS} groupings`);
  return Object.fromEntries(
    entries.map(([grouping, groups]) => {
      if (!(SHELF_FILTERS as readonly string[]).includes(grouping) && !PLUGIN_KEY.test(grouping))
        throw invalidInput(`There is no grouping "${grouping}"`);
      if (!Array.isArray(groups) || groups.length > MAX_GROUPS || groups.some((group) => typeof group !== "string"))
        throw invalidInput(`The groups of "${grouping}" must be a list of at most ${MAX_GROUPS} names`);
      return [grouping, [...new Set(groups as string[])]];
    }),
  );
}

/** A change a plugin asks for, checked. */
export function normalizeScopeChange(value: unknown): PluginBooksScopeChange {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalidInput("A scope must be an object");
  const { filter, group, order } = value as Partial<Record<keyof PluginBooksScopeChange, unknown>>;
  if (group !== undefined && (typeof group !== "string" || !(GROUPS.includes(group) || PLUGIN_KEY.test(group))))
    throw invalidInput("There is no such grouping");
  if (order !== undefined && !ORDERS.includes(order as never)) throw invalidInput("There is no such order");
  return {
    ...(filter === undefined ? {} : { filter: filterOf(filter) }),
    ...(group === undefined ? {} : { group: group as string }),
    ...(order === undefined ? {} : { order: order as PluginBooksScope["order"] }),
  };
}
