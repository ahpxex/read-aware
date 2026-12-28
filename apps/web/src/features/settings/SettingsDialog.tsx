import { Fragment, useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState } from "react";
import {
  BookOpen,
  CaretLeft,
  CaretRight,
  Database,
  Info,
  Keyboard,
  Palette,
  PuzzlePiece,
  Rows,
  SlidersHorizontal,
  Sparkle,
  UserCircle,
  X,
  type Icon,
} from "@phosphor-icons/react";
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import {
  Divider,
  IconButton,
  overlayInsetClassName,
  ScrollArea,
  useBodyScrollLock,
  useEscapeLayer,
} from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { usePhoneViewport } from "@read-aware/ui/media";
import { useBackInterceptor } from "@/hooks/useBackInterceptor";
import { isIOS, isMobileOS } from "@/platform/environment";
import { usePanelSwipeDismiss } from "../reader";
import { useTranslation } from "@/i18n";
import {
  activeSettingsSectionAtom,
  settingsSectionRequestAtom,
  workspaceSourcesAtom,
  type CoreSettingsSectionId,
  type SettingsSectionId,
} from "@/state/ui";
import {
  actorFromEvent,
  causalActor,
  mergeEventCauses,
  stampEventCause,
  type DomainActor,
} from "@/platform/domain-actor";
import { workspace } from "@/services/workspace";
import { installedPluginsAtom } from "../plugins/state/plugin-store";
import { pinnedPluginSettingsAtom, remindersProvider } from "@/features/plugins";
import type { InstalledPlugin } from "../plugins/lib/plugin-types";
import { pluginDisplayName } from "@/i18n/plugin-text";
import {
  PLUGIN_PAGES_PARENT,
  hasSettingsPage,
  isForwardSettingsMove,
  parentSettingsSection,
  railSettingsSection,
  resolveSettingsSection,
  settingsPageTarget,
  type SettingsPages,
} from "./lib/settings-navigation";
import { AboutPanel } from "./sections/AboutPanel";
import { AccountPanel } from "./sections/AccountPanel";
import { PluginSettingsSectionPanel } from "./sections/PluginSettingsSectionPanel";
import { AIPanel } from "./sections/AIPanel";
import { AppearancePanel } from "./sections/AppearancePanel";
import { DataSyncPanel } from "./sections/DataSyncPanel";
import { GeneralPanel } from "./sections/GeneralPanel";
import { MenusPanel } from "./sections/MenusPanel";
import { ReadingPanel } from "./sections/ReadingPanel";
import { PluginsPanel } from "./sections/PluginsPanel";
import { ShortcutsPanel } from "./sections/ShortcutsPanel";

// Deep-linkable from anywhere via `settingsSectionRequestAtom` — the id union
// lives with the atom so requesters don't import the dialog. Panels exist for
// the CORE ids; `plugin:<id>` requests resolve to a plugin page under Plugins.
type SectionId = CoreSettingsSectionId;

type SettingsSection = {
  id: SectionId;
  icon: Icon;
  Panel: () => React.JSX.Element;
  /** Whether this platform has anything to set here; listed when absent. */
  available?: () => boolean;
};

// Three bands: what the product is (general/reading/ai/plugins), making it
// yours (theme/customize/shortcuts), then the account with the data it syncs,
// and the app itself. Pinned plugin pages follow as their own group.
const SECTIONS: SettingsSection[] = [
  { id: "general", icon: SlidersHorizontal, Panel: GeneralPanel },
  { id: "reading", icon: BookOpen, Panel: ReadingPanel },
  { id: "ai", icon: Sparkle, Panel: AIPanel },
  { id: "plugins", icon: PuzzlePiece, Panel: PluginsPanel },
  { id: "appearance", icon: Palette, Panel: AppearancePanel },
  { id: "menus", icon: Rows, Panel: MenusPanel },
  // Keyboard shortcuts; a phone's volume keys are set under Reading.
  { id: "shortcuts", icon: Keyboard, Panel: ShortcutsPanel, available: () => !isMobileOS() },
  { id: "account", icon: UserCircle, Panel: AccountPanel },
  { id: "dataSync", icon: Database, Panel: DataSyncPanel },
  { id: "about", icon: Info, Panel: AboutPanel },
];

/**
 * A page the dialog can show: a core section, or one installed plugin's
 * page. Plugin pages sit one level below Plugins (see
 * `lib/settings-navigation.ts`), so the rail keeps a fixed length however many
 * plugins are installed; the way in is the plugin's row on Plugins (or a
 * `plugin:<id>` deep link). A page the reader pinned is also a rail entry, in
 * a group of its own at the foot of the rail.
 */
type SettingsPageEntry = { kind: "core"; section: SettingsSection } | { kind: "plugin"; plugin: InstalledPlugin };

/** One top-level entry of the rail (and the phone's section list). */
type RailEntry = { key: SettingsSectionId; label: string; icon: Icon; pinned: boolean };

const pageKey = (page: SettingsPageEntry): SettingsSectionId =>
  page.kind === "core" ? page.section.id : `plugin:${page.plugin.manifest.id}`;

const EXIT_DURATION_MS = 220;
const INDICATOR_HEIGHT = 18;

type SettingsDialogProps = {
  open: boolean;
  onClose: () => void;
  workspaceToken?: number;
};

export function SettingsDialog({ open, onClose, workspaceToken = 0 }: SettingsDialogProps) {
  const { t } = useTranslation("settings");
  const titleId = useId();
  const closeTimerRef = useRef<number | null>(null);
  const navRef = useRef<HTMLElement | null>(null);
  const phonePageRef = useRef<HTMLElement | null>(null);
  const pageViewportRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const isPhone = usePhoneViewport();
  const [isPresent, setIsPresent] = useState(open);
  const [isClosing, setIsClosing] = useState(false);
  const workspaceSources = useAtomValue(workspaceSourcesAtom);
  const [direction, setDirection] = useState<"forward" | "backward">("forward");
  const [indicatorY, setIndicatorY] = useState<number | null>(null);

  const installedPlugins = useAtomValue(installedPluginsAtom);
  const pinnedPluginIds = useAtomValue(pinnedPluginSettingsAtom);
  const coreSections = SECTIONS.filter((section) => section.available?.() ?? true);
  // Every installed plugin has its page, opened from its row on Plugins.
  const pagePlugins = installedPlugins;
  const pinnedPlugins = pinnedPluginIds.flatMap((id) => pagePlugins.find((plugin) => plugin.manifest.id === id) ?? []);
  const reminders = remindersProvider(installedPlugins);
  const pages: SettingsPages = {
    core: coreSections.map((section) => section.id),
    plugins: new Set(pagePlugins.map((plugin): SettingsSectionId => `plugin:${plugin.manifest.id}`)),
    pinned: pinnedPlugins.map((plugin) => `plugin:${plugin.manifest.id}` as const),
    reminders: reminders ? `plugin:${reminders.manifest.id}` : null,
  };
  const railEntries: RailEntry[] = [
    ...coreSections.map((section) => ({
      key: section.id,
      label: t(`sections.${section.id}`),
      icon: section.icon,
      pinned: false,
    })),
    ...pinnedPlugins.map((plugin) => ({
      key: `plugin:${plugin.manifest.id}` as const,
      label: pluginDisplayName(plugin.manifest),
      icon: PuzzlePiece,
      pinned: true,
    })),
  ];
  /** The first pinned entry opens its own group, set off by a rule. */
  const startsPinnedGroup = (index: number) => railEntries[index]!.pinned && !railEntries[index - 1]?.pinned;
  /** The page a navigation target shows right now (a vanished plugin page shows Plugins). */
  function pageFor(section: SettingsSectionId): SettingsPageEntry {
    const resolved = resolveSettingsSection(pages, section);
    const plugin = pagePlugins.find((candidate) => `plugin:${candidate.manifest.id}` === resolved);
    if (plugin) return { kind: "plugin", plugin };
    return { kind: "core", section: coreSections.find((candidate) => candidate.id === resolved) ?? coreSections[0]! };
  }
  const pageLabel = (page: SettingsPageEntry) =>
    page.kind === "core" ? t(`sections.${page.section.id}`) : pluginDisplayName(page.plugin.manifest);

  // Desktop: the page shown beside the rail. Settings opens on General, as the
  // open-settings command and the Agent's navigation do.
  const [activeNavigation, setActiveNavigation] = useState(() =>
    stampEventCause({ section: "general" as SettingsSectionId }, "system"),
  );
  const activePage = pageFor(activeNavigation.section);
  const activeKey = pageKey(activePage);
  function setActiveSection(section: SettingsSectionId, source: DomainActor = "user") {
    setDirection(isForwardSettingsMove(pages, activeKey, section) ? "forward" : "backward");
    setActiveNavigation(stampEventCause({ section }, causalActor(source)));
  }

  // Phone: drill-in navigation — `null` shows the section list, a section
  // shows its page, and a plugin page sits one level deeper, under Plugins.
  // Reset to the list on every open.
  const [phoneNavigation, setPhoneNavigation] = useState(() =>
    stampEventCause({ section: null as SettingsSectionId | null }, "system"),
  );
  const phonePage = phoneNavigation.section === null ? null : pageFor(phoneNavigation.section);
  const phoneKey = phonePage ? pageKey(phonePage) : null;
  const phoneParent = phoneKey ? parentSettingsSection(pages, phoneKey) : null;
  function setPhoneSection(section: SettingsSectionId | null, source: DomainActor = "user") {
    // Only climbing back to the parent reads as backward; the section list
    // has its own return motion (`returnedFromPanelRef`).
    setDirection(section !== null && section === phoneParent ? "backward" : "forward");
    setPhoneNavigation(stampEventCause({ section }, causalActor(source)));
  }
  // The list page only animates when returning from a panel, not on open.
  const returnedFromPanelRef = useRef(false);
  const [sectionRequest, setSectionRequest] = useAtom(settingsSectionRequestAtom);

  /** One level up on the phone: a plugin page returns to Plugins, a section to the list. */
  function phoneBack() {
    if (phoneParent) {
      setPhoneSection(phoneParent);
      return;
    }
    returnedFromPanelRef.current = true;
    setPhoneSection(null);
  }

  usePanelSwipeDismiss(phonePageRef, {
    open: open && isPresent,
    enabled: isPhone && isIOS(),
    exit: "right",
    edgeOnly: true,
    navigationKey: phoneKey,
    onDismiss: () => {
      if (phoneKey !== null) phoneBack();
      else onClose();
    },
  });

  // Android back gesture: a drilled-in page is a deeper layer, so back goes
  // one level up; at the list level the event falls through and the
  // app-level handler closes the dialog itself.
  useBackInterceptor(() => {
    if (!open || !isPhone || phoneKey == null) return false;
    phoneBack();
    return true;
  });

  // The opening actor is read when the dialog opens; a new source alone never resets it.
  const resetPhoneNavigation = useEffectEvent(() =>
    setPhoneSection(null, actorFromEvent(workspaceSources.settingsOpen)),
  );
  // Opening resets the phone to the section list. Keyed on `open` alone: a
  // cold open also flips `isPresent`, and a reset re-run for that would
  // undo the deep-link drill-in below, which has already consumed its request.
  useEffect(() => {
    if (!open) return;
    if (closeTimerRef.current != null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    setIsPresent(true);
    setIsClosing(false);
    resetPhoneNavigation();
    returnedFromPanelRef.current = false;
  }, [open]);

  useEffect(() => {
    if (open || !isPresent) return;
    if (closeTimerRef.current != null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    setIsClosing(true);
    closeTimerRef.current = window.setTimeout(() => {
      setIsClosing(false);
      setIsPresent(false);
      closeTimerRef.current = null;
    }, EXIT_DURATION_MS);
  }, [open, isPresent]);

  // Deep-link: land on the requested page (drilled straight in on phones).
  // `plugin:<id>` requests land on that plugin's page under Plugins.
  // Declared AFTER the open-reset effect above so it runs later in the same
  // commit — the reset's `setPhoneSection(null)` cannot undo the drill-in.
  // One-shot: clearing the atom re-runs this effect, which bails immediately.
  // The available pages and the layout are read as of the request; only a new
  // request (or opening with one pending) lands. A request for a page that
  // does not exist is dropped.
  const landOnRequestedSection = useEffectEvent((request: SettingsSectionId) => {
    const source = actorFromEvent(workspaceSources.sectionRequest);
    const target = settingsPageTarget(pages, request);
    if (hasSettingsPage(pages, target)) {
      setActiveSection(target, source);
      if (isPhone) setPhoneSection(target, source);
    }
    setSectionRequest(null, source);
  });
  useEffect(() => {
    if (open && sectionRequest) landOnRequestedSection(sectionRequest);
  }, [open, sectionRequest]);

  useEffect(() => {
    return () => {
      if (closeTimerRef.current != null) {
        window.clearTimeout(closeTimerRef.current);
      }
    };
  }, []);

  // Escape closes Settings unless a menu or dialog opened inside it is open;
  // that one closes instead.
  useEscapeLayer(open, onClose);

  useBodyScrollLock(isPresent);

  const publishActiveSection = useSetAtom(activeSettingsSectionAtom);
  const currentKey = isPhone ? phoneKey : activeKey;
  const currentSection = open && isPresent && !isClosing ? currentKey : null;
  const navigation = isPhone ? phoneNavigation : activeNavigation;
  const visible = open && isPresent && !isClosing;
  const publishedSection = useRef<{
    section: SettingsSectionId | null;
    visible: boolean;
    isPhone: boolean;
    navigation: typeof navigation;
    pluginPages: SettingsPages["plugins"];
  } | null>(null);
  useLayoutEffect(() => {
    const previous = publishedSection.current;
    if (!previous || previous.section !== currentSection) {
      const sources: object[] = [];
      if (!previous || previous.visible !== visible) sources.push(workspaceSources.settingsOpen);
      if (previous && previous.isPhone !== isPhone) sources.push(stampEventCause({}, "system"));
      if (previous && previous.navigation !== navigation && previous.isPhone === isPhone) sources.push(navigation);
      // A plugin page disappearing (disabled, or no longer declaring settings)
      // moves the dialog to Plugins without a click. Only join that registry
      // mutation when it changes the page this navigation resolves to.
      if (
        previous &&
        navigation.section !== null &&
        resolveSettingsSection({ ...pages, plugins: previous.pluginPages }, navigation.section) !==
          resolveSettingsSection(pages, navigation.section)
      )
        sources.push(installedPlugins);
      publishActiveSection(currentSection, actorFromEvent(mergeEventCauses(sources, {})));
    }
    publishedSection.current = { section: currentSection, visible, isPhone, navigation, pluginPages: pages.plugins };
  });
  // Settle on the fallback once a plugin page has gone away, so re-enabling
  // that plugin from the Plugins page does not pull the dialog back into it.
  // Runs after the publish above, which already attributed the move to the
  // registry; the settled navigation then resolves to the same page.
  useLayoutEffect(() => {
    if (activeNavigation.section !== activeKey)
      setActiveNavigation(stampEventCause({ section: activeKey }, actorFromEvent(installedPlugins)));
    if (phoneNavigation.section !== phoneKey)
      setPhoneNavigation(stampEventCause({ section: phoneKey }, actorFromEvent(installedPlugins)));
  }, [activeNavigation.section, activeKey, phoneNavigation.section, phoneKey, installedPlugins]);
  useLayoutEffect(() => {
    if (currentSection) workspace.acknowledge("settings", workspaceToken);
  }, [currentSection, workspaceToken]);

  // The rail marks the active page's top-level entry — Plugins while one of
  // its unpinned plugin pages is open.
  const railSection = railSettingsSection(pages, activeKey);
  const railIndex = railEntries.findIndex((entry) => entry.key === railSection);

  // Every page opens at its top. The viewport outlives page switches, so it
  // would otherwise carry the previous page's offset — opening a plugin from
  // far down the Plugins list would hide the breadcrumb that leads back.
  const shownKey = isPhone ? phoneKey : activeKey;
  useLayoutEffect(() => {
    pageViewportRef.current?.scrollTo({ top: 0 });
  }, [shownKey]);

  // Slide the active-section indicator to the centre of the active nav item.
  useLayoutEffect(() => {
    if (!isPresent || isPhone) return;
    const nav = navRef.current;
    const item = itemRefs.current[railIndex];
    if (!nav || !item) return;
    const navRect = nav.getBoundingClientRect();
    const itemRect = item.getBoundingClientRect();
    setIndicatorY(itemRect.top - navRect.top + itemRect.height / 2 - INDICATOR_HEIGHT / 2);
  }, [railIndex, isPresent, isPhone]);

  function selectSection(section: SettingsSectionId) {
    if (section === activeKey) return;
    setActiveSection(section);
  }

  /** A plugin page's way back up: return to Plugins and keep focus on its rail item. */
  function returnToPluginsPage() {
    selectSection(PLUGIN_PAGES_PARENT);
    itemRefs.current[railEntries.findIndex((entry) => entry.key === PLUGIN_PAGES_PARENT)]?.focus();
  }

  if (!isPresent) return null;

  const isVisible = open && !isClosing;

  const renderPage = (page: SettingsPageEntry, parent?: { label: string; onSelect: () => void }) =>
    page.kind === "core" ? <page.section.Panel /> : <PluginSettingsSectionPanel plugin={page.plugin} parent={parent} />;

  if (isPhone) {
    return (
      <div
        className={cn(
          "fixed inset-0 z-[60] bg-[var(--ra-main-surface-color)]",
          "transition-opacity duration-220 ease-[var(--ra-ease-out-quart)] motion-reduce:transition-none",
          isVisible ? "opacity-100" : "opacity-0",
        )}
      >
        <section
          ref={phonePageRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          className="flex h-full w-full flex-col bg-[var(--ra-main-surface-color)] text-fg"
        >
          {/* Top bar: back (inside a page) + current title + close. */}
          <div
            className="flex shrink-0 items-center gap-1.5 border-b border-border/70"
            style={{
              height: "calc(3rem + var(--ra-safe-top))",
              paddingTop: "var(--ra-safe-top)",
              paddingLeft: "max(0.75rem, var(--ra-safe-left))",
              paddingRight: "max(0.75rem, var(--ra-safe-right))",
            }}
          >
            {phonePage && (
              <IconButton
                label={phoneParent ? t(`sections.${phoneParent}`) : t("dialog.title")}
                size="sm"
                onClick={phoneBack}
                className="shrink-0 text-fg-muted"
                icon={<CaretLeft size={18} weight="regular" aria-hidden="true" />}
              />
            )}
            <h2
              id={titleId}
              className={cn("min-w-0 flex-1 truncate font-serif text-base font-medium text-fg", !phonePage && "pl-2")}
            >
              {phonePage ? pageLabel(phonePage) : t("dialog.title")}
            </h2>
            <IconButton
              label={t("dialog.close")}
              size="sm"
              onClick={onClose}
              // The icon, not the button around it, ends where the page does.
              className="mr-1.5 shrink-0"
              icon={<X size={16} weight="regular" aria-hidden="true" />}
            />
          </div>

          <ScrollArea
            ref={pageViewportRef}
            className="min-h-0 flex-1 pl-[var(--ra-safe-left)] pr-[var(--ra-safe-right)]"
          >
            {phonePage ? (
              <div
                key={pageKey(phonePage)}
                className={cn(
                  "pb-[var(--ra-safe-bottom)]",
                  direction === "forward" ? "ra-motion-tab-panel-in-forward" : "ra-motion-tab-panel-in-backward",
                )}
              >
                {renderPage(phonePage)}
              </div>
            ) : (
              <nav
                key="section-list"
                aria-label={t("dialog.sectionsLabel")}
                className={cn(
                  "flex flex-col py-1 pb-[var(--ra-safe-bottom)]",
                  returnedFromPanelRef.current && "ra-motion-tab-panel-in-backward",
                )}
              >
                {railEntries.map((entry, index) => {
                  const EntryIcon = entry.icon;
                  return (
                    // oxlint-disable-next-line react/forbid-elements -- full-width phone section row (icon, title, chevron); Button has no list-row form
                    <button
                      key={entry.key}
                      type="button"
                      onClick={() => setPhoneSection(entry.key)}
                      className={cn(
                        "flex items-center gap-3 border-b border-border/50 px-5 py-3.5 text-left transition-colors active:bg-fill",
                        startsPinnedGroup(index) && "mt-3 border-t",
                      )}
                    >
                      <EntryIcon size={18} weight="regular" aria-hidden="true" className="shrink-0 text-fg-muted" />
                      <span className="min-w-0 flex-1 truncate font-sans text-sm text-fg">{entry.label}</span>
                      <CaretRight size={14} weight="regular" aria-hidden="true" className="shrink-0 text-fg-subtle" />
                    </button>
                  );
                })}
              </nav>
            )}
          </ScrollArea>
        </section>
      </div>
    );
  }

  return (
    <div
      className={cn(
        "ra-scrim fixed inset-0 z-[60] flex items-center justify-center bg-stone-950/35 backdrop-blur-sm",
        overlayInsetClassName,
        "transition-[opacity,backdrop-filter] duration-220 ease-[var(--ra-ease-out-quart)] motion-reduce:transition-none",
        isVisible ? "opacity-100" : "opacity-0",
      )}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className={cn(
          "flex h-[min(85vh,42rem)] max-h-full w-full max-w-3xl overflow-hidden rounded-surface border border-border bg-[var(--ra-main-surface-color)] text-fg",
          "transition-[opacity,translate,scale] duration-260 ease-[var(--ra-ease-out-quint)] motion-reduce:transition-none",
          isVisible ? "translate-y-0 scale-100 opacity-100" : "translate-y-2 scale-[0.985] opacity-0",
        )}
      >
        <nav
          ref={navRef}
          aria-label={t("dialog.sectionsLabel")}
          className="relative flex w-max min-w-48 max-w-64 shrink-0 flex-col gap-0.5 overflow-y-auto border-r border-border/70 p-3"
        >
          <h2 id={titleId} className="px-3 pb-2.5 pt-1.5 font-serif text-base font-medium text-fg">
            {t("dialog.title")}
          </h2>

          {indicatorY != null && (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute left-1 top-0 w-[3px] rounded-full bg-fg transition-transform duration-300 ease-[var(--ra-ease-out-quint)] motion-reduce:transition-none"
              style={{ height: INDICATOR_HEIGHT, transform: `translateY(${indicatorY}px)` }}
            />
          )}

          {railEntries.map((entry, index) => {
            const active = index === railIndex;
            const EntryIcon = entry.icon;
            return (
              <Fragment key={entry.key}>
                {startsPinnedGroup(index) && <Divider className="mx-3 my-1.5 shrink-0 border-border/70" />}
                {/* oxlint-disable-next-line react/forbid-elements -- section nav rail item with roving focus refs and aria-current */}
                <button
                  ref={(el) => {
                    itemRefs.current[index] = el;
                  }}
                  type="button"
                  // On one of its sub-pages the section is the current location's
                  // ancestor rather than the page itself.
                  aria-current={active ? (entry.key === activeKey ? "page" : "true") : undefined}
                  onClick={() => selectSection(entry.key)}
                  className={cn(
                    "flex items-center gap-2.5 rounded-control px-3 py-2 text-left font-sans text-sm transition-colors",
                    active ? "font-medium text-fg" : "text-fg-muted hover:text-fg",
                  )}
                >
                  <EntryIcon size={16} weight={active ? "fill" : "regular"} aria-hidden="true" className="shrink-0" />
                  {/* The rail is as wide as its longest name. Every name holds the width of
                      its selected weight, so choosing a section never moves the page. */}
                  <span
                    data-label={entry.label}
                    className="min-w-0 flex-1 truncate after:invisible after:block after:h-0 after:overflow-hidden after:font-medium after:content-[attr(data-label)]"
                  >
                    {entry.label}
                  </span>
                </button>
              </Fragment>
            );
          })}
        </nav>

        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex shrink-0 justify-end px-3 pt-3">
            <IconButton
              label={t("dialog.close")}
              size="sm"
              onClick={onClose}
              icon={<X size={14} weight="regular" aria-hidden="true" />}
            />
          </div>
          <ScrollArea ref={pageViewportRef} className="min-h-0 flex-1">
            <div
              key={activeKey}
              className={direction === "forward" ? "ra-motion-tab-panel-in-forward" : "ra-motion-tab-panel-in-backward"}
            >
              {renderPage(
                activePage,
                parentSettingsSection(pages, activeKey)
                  ? { label: t(`sections.${PLUGIN_PAGES_PARENT}`), onSelect: returnToPluginsPage }
                  : undefined,
              )}
            </div>
          </ScrollArea>
        </div>
      </section>
    </div>
  );
}
