import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { WorkspaceTarget } from "@read-aware/core";
import type { RuntimeDeps } from "../ports";
import { requireCollection } from "./collections";
import { textResult } from "./tool-result";
import { lit, nullable, obj, oneOf, opt, str, union } from "@earendil-works/pi-schema";

/** Which page the app shows. What is on the page is read and changed through the tools for that data. */
export function buildWorkspaceTools(deps: RuntimeDeps): AgentTool[] {
  return [
    {
      name: "navigate_app",
      label: "Navigate app",
      description:
        "Show the reader a page of the app when they ask to go there: the shelf or one of its collections, the conversations page (agent), statistics, the highlights & notes page (annotations), or a settings section. Settings open over the book being read; the other pages close it, keeping its place. To change something, use the tool for it instead of opening its page. Settings sections: account (sign-in, plan, storage and AI credit usage), general, appearance, reading, reminders (the page of the plugin that provides reminders), ai, plugins, menus, shortcuts, dataSync (sync status, books waiting to upload, backup, data location), about; installed plugin sections: plugin:<id>.",
      parameters: obj({
        target: union([
          obj({ surface: lit("shelf"), collectionId: opt(nullable(str({ maxLength: 256 }))) }),
          obj({ surface: oneOf(["agent", "stats", "annotations"]) }),
          obj({ surface: lit("settings"), section: opt(str({ maxLength: 263 })) }),
        ]),
      }),
      execute: async (_id, input, signal) => {
        signal?.throwIfAborted();
        const { target } = input as { target: WorkspaceTarget };
        if (target.surface === "shelf" && target.collectionId) await requireCollection(deps, target.collectionId);
        const { status, snapshot } = await deps.workspace.navigate(target, signal);
        signal?.throwIfAborted();
        return textResult({
          status,
          surface: snapshot.surface,
          collectionId: snapshot.collectionId,
          settingsSection: snapshot.settings.open ? snapshot.settings.section : null,
        });
      },
    },
  ];
}
