/** The pages of the settings dialog, as the rest of the app names one to open (`settingsSectionRequestAtom`). */
import type { WORKSPACE_SETTINGS_SECTIONS, WorkspaceSettingsSection } from "@read-aware/core";

export type CoreSettingsSectionId = (typeof WORKSPACE_SETTINGS_SECTIONS)[number];

/** The pages one level below a core section. */
export const SETTINGS_SUBPAGES = {
  menus: [
    "primaryNav",
    "shelfHeader",
    "agentComposer",
    "readerHeader",
    "readerToolbar",
    "selection",
    "readerComposer",
    "headerFooter",
    "sections",
  ],
  ai: ["questions", "webSearch"],
  about: ["diagnostics"],
} as const satisfies Partial<Record<CoreSettingsSectionId, readonly string[]>>;

type SubpageOf<Section extends keyof typeof SETTINGS_SUBPAGES> =
  `${Section}/${(typeof SETTINGS_SUBPAGES)[Section][number]}`;
export type SettingsSubpageId = {
  [Section in keyof typeof SETTINGS_SUBPAGES]: SubpageOf<Section>;
}[keyof typeof SETTINGS_SUBPAGES];

/** A page the dialog can stand on. */
export type SettingsLocation = WorkspaceSettingsSection | SettingsSubpageId;

/** The tabs of Reading, in their order: the three the reader's own panel has too, then the page's own. */
export const READING_TABS = ["text", "layout", "page", "controls"] as const;
export type ReadingTab = (typeof READING_TABS)[number];

/** A page to open, or one of Reading's tabs. */
export type SettingsRequest = SettingsLocation | { page: "reading"; tab: ReadingTab };
