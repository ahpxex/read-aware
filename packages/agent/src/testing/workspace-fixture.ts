import { normalizeWorkspaceTarget, type WorkspaceSnapshot } from "@read-aware/core";
import type { RuntimeDeps } from "../ports";

/** In-memory presentation only; never evidence of native rendering. */
export function createWorkspaceFixture(): RuntimeDeps["workspace"] {
  let state: WorkspaceSnapshot = {
    revision: 1,
    surface: "shelf",
    collectionId: null,
    settings: { open: false, section: null },
    search: { open: false, query: "" },
    selection: { active: false, total: 0, bookIds: [], nextCursor: null },
  };
  return {
    navigate: async (input, signal) => {
      signal?.throwIfAborted();
      const target = normalizeWorkspaceTarget(input);
      state = { ...state, revision: state.revision + 1, settings: { open: false, section: null } };
      if (target.surface === "settings") state.settings = { open: true, section: target.section! };
      else if (target.surface !== "search") {
        state.surface = target.surface;
        state.collectionId = target.surface === "shelf" ? (target.collectionId ?? null) : null;
      }
      return { status: "completed", snapshot: structuredClone(state) };
    },
  };
}
