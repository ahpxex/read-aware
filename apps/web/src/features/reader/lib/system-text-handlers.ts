/**
 * The system text actions bound to one passage (see hooks/useSystemTextActions).
 *
 * The passage is pinned when the handlers are made, not read when one runs:
 * a handler can run long after its menu went away. The Look up entry's dialog
 * offers the system dictionary while its answer loads (plugins/lib/lookup-source),
 * and by then the selection it was opened on has usually been cleared. Where
 * the passage is drawn is still measured when the handler runs, since the
 * page can have moved in between.
 */
import type { LookUpRequest, TextApp } from "../../../platform/text-services";
import type { LookUpPlacement } from "./text-service-placement";
import type { SelectionOverlayRect } from "./selection-overlay";

/** A passage a menu acts on: its text, its CFI when it has one, and the
 *  rect (reader-root coordinates) its menu is anchored to. */
export type SystemTextPassage = {
  text: string;
  cfiRange: string | null;
  anchorRect: SelectionOverlayRect | null;
};

/** The system text actions, bound to one passage. */
export type SystemTextHandlers = {
  lookUp: () => void;
  share: () => void;
  openApp: (app: TextApp) => void;
};

export type SystemTextFailureKey = "textServices.lookUpFailed" | "textServices.shareFailed" | "textServices.openFailed";

export type SystemTextPorts = {
  lookUpText: (request: LookUpRequest) => Promise<void>;
  shareText: (text: string) => Promise<void>;
  openTextApp: (app: TextApp, text: string) => Promise<void>;
  /** Where the passage is drawn, measured when a handler runs. */
  placementOf: (passage: SystemTextPassage) => LookUpPlacement;
  fail: (key: SystemTextFailureKey, error: unknown, app?: string) => void;
};

/** Handlers for `passage`; with no passage they do nothing. */
export function bindSystemTextHandlers(passage: SystemTextPassage | null, ports: SystemTextPorts): SystemTextHandlers {
  return {
    lookUp: () => {
      if (!passage) return;
      ports
        .lookUpText({ text: passage.text, ...ports.placementOf(passage) })
        .catch((error: unknown) => ports.fail("textServices.lookUpFailed", error));
    },
    share: () => {
      if (!passage) return;
      ports.shareText(passage.text).catch((error: unknown) => ports.fail("textServices.shareFailed", error));
    },
    openApp: (app) => {
      if (!passage) return;
      ports
        .openTextApp(app, passage.text)
        .catch((error: unknown) => ports.fail("textServices.openFailed", error, app.label));
    },
  };
}
