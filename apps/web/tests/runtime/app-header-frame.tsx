/**
 * The app header at its most crowded, alone in a page, for the header layout
 * regressions (`app-header-layout-regressions.ts`). The suite loads this page
 * into iframes of several widths: the iframe is the window, so the phone
 * media query and the header's own measurements see the width it is given.
 *
 * `?chrome=mac` stamps the macOS shell (traffic-light inset on the left,
 * cluster on the right); `?chrome=custom` the frameless Windows shell
 * (caption controls on the right, cluster on the left). The page sets
 * `window.__appHeaderReady` once the header has rendered and measured.
 */
import { createStore, Provider } from "jotai";
import { createRoot } from "react-dom/client";
import { ArrowsClockwise, Export, Trash } from "@phosphor-icons/react";
import { IconButton, ToastProvider } from "@read-aware/ui";
import { initI18n } from "../../src/i18n";
import { AppHeader } from "../../src/features/navigation/components/AppHeader";
import { shelfViewControl } from "../../src/features/navigation/components/header.fixtures";
import type { HeaderActionEntry } from "../../src/features/navigation/lib/header-actions";
import {
  CORE_DESTINATION_IDS,
  CORE_MENU_DEFAULTS,
  CORE_OVERFLOW_DEFAULTS,
  menuConfigAtom,
  pluginMenuId,
  type MenuSurface,
} from "../../src/features/menus/state/menu-config";
import type { RegisteredHeaderAction } from "../../src/features/plugins/lib/plugin-types";
import { headerActionsAtom } from "../../src/features/plugins/state/plugin-store";
import "../../src/index.css";

declare global {
  interface Window {
    __appHeaderReady?: boolean;
  }
}

const pluginActions: RegisteredHeaderAction[] = [
  {
    id: "notebook",
    title: "Vocabulary notebook",
    icon: "notebook",
    surface: "shelf",
    presentation: "page",
    key: "vocab:notebook",
    pluginId: "vocab",
    pluginName: "Vocabulary",
    view: () => ({ kind: "detail", content: [] }),
  },
  {
    id: "feeds",
    title: "Feeds",
    icon: "rows",
    surface: "shelf",
    presentation: "popup",
    key: "rss:feeds",
    pluginId: "rss",
    pluginName: "RSS Reader",
    view: () => ({ kind: "detail", content: [] }),
  },
];

const action = (id: string, label: string, icon: typeof Trash): HeaderActionEntry => ({
  id,
  inline: <IconButton size="sm" label={label} icon={<IconOf icon={icon} />} />,
  overflow: { id, label, run: () => {} },
});

function IconOf({ icon: Icon }: { icon: typeof Trash }) {
  return <Icon size={16} weight="regular" aria-hidden="true" />;
}

/** The Agent page's conversation controls, ahead of the shelf items. */
const conversationActions = [
  action("new", "New conversation", ArrowsClockwise),
  action("export", "Export conversation", Export),
  action("clear", "Clear conversation", Trash),
];

const chrome = new URLSearchParams(location.search).get("chrome") === "custom" ? "custom" : "mac";
document.documentElement.setAttribute("data-tauri", "true");
document.documentElement.setAttribute("data-os", chrome === "custom" ? "windows" : "mac");

const store = createStore();
store.set(headerActionsAtom, pluginActions);
const layout = (surface: MenuSurface) => ({
  visible: [...CORE_MENU_DEFAULTS[surface]],
  overflow: [...CORE_OVERFLOW_DEFAULTS[surface]],
});
store.set(menuConfigAtom, {
  // All four destinations, the most the navigation takes.
  primaryNav: { visible: [...CORE_DESTINATION_IDS], overflow: [] },
  // Every shelf item and both plugin pages inline.
  shelfHeader: {
    visible: [...CORE_MENU_DEFAULTS.shelfHeader, ...pluginActions.map((entry) => pluginMenuId(entry.key))],
    overflow: [...CORE_OVERFLOW_DEFAULTS.shelfHeader],
  },
  readerHeader: layout("readerHeader"),
  readerToolbar: layout("readerToolbar"),
  selection: layout("selection"),
});

await initI18n("en");
const root = document.getElementById("root");
if (!root) throw new Error("The frame has no root element");
createRoot(root).render(
  <Provider store={store}>
    <ToastProvider>
      <div className="bg-[var(--ra-main-surface-color)] text-fg">
        <AppHeader
          chrome={chrome}
          activeTopNav="agent"
          isImporting
          onImport={() => {}}
          onImportFolder={() => {}}
          onOpenSettings={() => {}}
          onOpenSearch={() => {}}
          onTopNavChange={() => {}}
          leadingStatus={<span className="text-caption text-fg-muted">Update available</span>}
          viewControl={shelfViewControl}
          actions={conversationActions}
        />
      </div>
    </ToastProvider>
  </Provider>,
);
// The header measures in a layout effect and re-renders once; two frames let
// that settle before the suite reads the layout.
await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
window.__appHeaderReady = true;
