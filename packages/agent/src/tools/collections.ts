import { AppError, type CollectionSummary } from "@read-aware/core";
import type { RuntimeDeps } from "../ports";

/** The collection of this id. Like a book's, an id nothing has is a mistake to correct, not an empty shelf. */
export async function requireCollection(
  deps: Pick<RuntimeDeps, "library">,
  collectionId: string,
): Promise<CollectionSummary> {
  const collection = (await deps.library.listCollections()).find((entry) => String(entry.id) === collectionId);
  if (!collection)
    throw new AppError("ui/invalid-target", `Unknown collection: ${collectionId}. Ids come from list_collections.`);
  return collection;
}
