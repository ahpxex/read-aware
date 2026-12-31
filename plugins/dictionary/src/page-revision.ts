import type { PluginActionRegistration } from "@read-aware/plugin-types";

/** Asks the reader for a page content's notes anew, because what they are made from changed. */
export function pageRevision(registration: PluginActionRegistration): () => void {
  let revision = 0;
  return () => {
    revision += 1;
    registration.updateState({ revision, visible: true, enabled: true }).catch((error: unknown) => {
      console.warn("Dictionary: the page could not be asked to show its content anew", error);
    });
  };
}
