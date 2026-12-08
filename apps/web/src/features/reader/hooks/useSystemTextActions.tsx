/**
 * The operating system's text services as reader actions (issue #55): Look Up
 * in the system dictionary (macOS, iOS), and on Android each installed app
 * that accepts selected text plus Share. The reader's menus offer them beside
 * its own actions, for the same passage the menu was opened on.
 *
 * Every surface that offers selection actions (the selection bar, the
 * text-unit menu, the touch hold menu, the annotation menu) takes its items
 * from `useSystemTextMenuItems`, so they agree on what exists and how it is
 * named; where an item sits is the user's selection-menu arrangement.
 *
 * Where a lookup plugin shows its Look up entry, the system dictionary is not
 * a second item: it is that entry's other source (plugins/lib/lookup-source),
 * reached through `useSystemLookUp`.
 */
import { BookOpenText, ShareNetwork } from "@phosphor-icons/react";
import { useAtomValue } from "jotai";
import { useCallback, useRef, type ReactNode, type RefObject } from "react";
import { useToast } from "@read-aware/ui";
import { describeError, useTranslation } from "../../../i18n";
import { useTextServices } from "../../../hooks/useTextServices";
import { TextAppIcon } from "../../../components/TextAppIcon";
import { lookUpText, openTextApp, shareText, type TextApp } from "../../../platform/text-services";
import { createLogger } from "../../../platform/logger";
import { lookupEntryAction } from "../../plugins/lib/plugin-action-state";
import type { SelectionActionSource } from "../../plugins/lib/plugin-types";
import { selectionActionsAtom } from "../../plugins/state/plugin-store";
import { textAppMenuId } from "../../menus/state/menu-config";
import type { FoliateView } from "../lib/foliate-engine";
import type { SelectionOverlayRect } from "../lib/selection-overlay";
import {
  liveRangeForCfi,
  rangePlacement,
  rootRectToViewport,
  type LookUpPlacement,
} from "../lib/text-service-placement";

const log = createLogger("reader");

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

export type SystemTextMenuItem = {
  /** The selection-menu id (`core:lookUp`, `core:share`, `textapp:…`). */
  id: string;
  label: string;
  renderIcon: (size: number) => ReactNode;
  run: () => void;
};

type FailureKey = "textServices.lookUpFailed" | "textServices.shareFailed" | "textServices.openFailed";

export function useSystemTextActions({
  viewRef,
  readerRootRef,
  passageFor,
}: {
  viewRef: RefObject<FoliateView | null>;
  readerRootRef: RefObject<HTMLElement | null>;
  passageFor: (source: SelectionActionSource) => SystemTextPassage | null;
}): { handlersFor: (source: SelectionActionSource) => SystemTextHandlers } {
  const { toast } = useToast();
  const { t } = useTranslation("reader");
  const failRef = useRef<(key: FailureKey, error: unknown, app?: string) => void>(() => {});
  failRef.current = (key, error, app) => {
    log.error(`system text service failed (${key})`, error);
    toast({ variant: "destructive", title: t(key, { app: app ?? "" }), description: describeError(error).body });
  };
  // Read at action time: a menu outlives the render it was created in.
  const passageForRef = useRef(passageFor);
  passageForRef.current = passageFor;

  /** Where the passage is drawn: its live first line and font when its
   *  section is rendered, else the menu's anchor, else the reader's centre. */
  const placementOf = useCallback(
    (passage: SystemTextPassage): LookUpPlacement => {
      const root = readerRootRef.current;
      const range = passage.cfiRange ? liveRangeForCfi(viewRef.current, passage.cfiRange) : null;
      const live = range && root ? rangePlacement(range, root) : null;
      if (live) return live;
      const rootRect = root?.getBoundingClientRect() ?? { left: 0, top: 0, width: innerWidth, height: innerHeight };
      const anchor = passage.anchorRect ?? {
        left: rootRect.width / 2,
        top: rootRect.height / 2,
        width: 1,
        height: 1,
      };
      return { anchor: rootRectToViewport(anchor, rootRect) };
    },
    [readerRootRef, viewRef],
  );

  const handlersFor = useCallback(
    (source: SelectionActionSource): SystemTextHandlers => ({
      lookUp: () => {
        const passage = passageForRef.current(source);
        if (!passage) return;
        lookUpText({ text: passage.text, ...placementOf(passage) }).catch((error: unknown) =>
          failRef.current("textServices.lookUpFailed", error),
        );
      },
      share: () => {
        const passage = passageForRef.current(source);
        if (!passage) return;
        shareText(passage.text).catch((error: unknown) => failRef.current("textServices.shareFailed", error));
      },
      openApp: (app) => {
        const passage = passageForRef.current(source);
        if (!passage) return;
        openTextApp(app, passage.text).catch((error: unknown) =>
          failRef.current("textServices.openFailed", error, app.label),
        );
      },
    }),
    [placementOf],
  );

  return { handlersFor };
}

/** The system dictionary for the passage `handlers` are bound to, or null
 *  where the host has none: the Look up entry's other source. */
export function useSystemLookUp(handlers: SystemTextHandlers | null): (() => void) | null {
  const services = useTextServices();
  return handlers && services.lookUp ? handlers.lookUp : null;
}

/** The system text items this host offers, bound to `handlers`; none when the
 *  menu has no passage (null handlers). */
export function useSystemTextMenuItems(handlers: SystemTextHandlers | null): SystemTextMenuItem[] {
  const { t } = useTranslation("reader");
  const services = useTextServices();
  const pluginLookUp = lookupEntryAction(useAtomValue(selectionActionsAtom)) !== null;
  if (!handlers) return [];
  const items: SystemTextMenuItem[] = [];
  if (services.lookUp && !pluginLookUp) {
    items.push({
      id: "core:lookUp",
      label: t("menu.lookUp"),
      renderIcon: (size) => <BookOpenText size={size} weight="regular" aria-hidden="true" />,
      run: handlers.lookUp,
    });
  }
  if (services.share) {
    items.push({
      id: "core:share",
      label: t("menu.share"),
      renderIcon: (size) => <ShareNetwork size={size} weight="regular" aria-hidden="true" />,
      run: handlers.share,
    });
  }
  for (const app of services.apps) {
    items.push({
      id: textAppMenuId(app),
      label: app.label,
      renderIcon: (size) => <TextAppIcon app={app} size={size} />,
      run: () => handlers.openApp(app),
    });
  }
  return items;
}
