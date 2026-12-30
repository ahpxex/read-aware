import { foldForSearch } from "@read-aware/core";

/** Case-insensitive substring match over any of the given fields. */
export function matchesPluginQuery(query: string, ...fields: (string | undefined)[]): boolean {
  const needle = foldForSearch(query.trim());
  if (!needle) return true;
  return fields.some((field) => !!field && foldForSearch(field).includes(needle));
}
