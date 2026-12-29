/**
 * Arrange-by-drag editor for one surface's menu layout, rendered as the real
 * thing: a bar of icon buttons (the surface as it looks live, dots trigger at
 * the end) with the overflow panel opened beneath it. Items drag directly
 * between bar and panel; hover tooltips name them. Everything drags; widget
 * items placed in the overflow still render inline live (renderableLayout).
 *
 * Each item is also a button named for it, in a list named for its zone,
 * whose menu holds its moves (one place along, to the More menu or back to
 * the bar, a page to the other surface that offers pages): the keyboard,
 * screen reader and touch path. Focus stays on the moved item and its new
 * place is announced (`useMenuItemMoves`).
 *
 * Destinations (pages) are shared by the primary navigation and the shelf
 * header and live in one of them, so they also drag between those two
 * editors. The primary navigation has no hidden zone: dragging a page out of
 * it means placing it in the shelf header. The pages it does not hold are
 * listed below it, each a button that adds it. Every drop and every move goes
 * through `moveMenuItem`, the rule the live header and the settings tool share.
 */
import { DotsThreeVertical, Plus } from "@phosphor-icons/react";
import { Fragment, useId, type ReactNode } from "react";
import { atom, useAtom, useAtomValue } from "jotai";
import { Button, Caption, DropdownMenu } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { useLocale, useTranslation } from "@/i18n";
import {
  contributionOrigin,
  contributionText,
  headerActionsAtom,
  renderPluginIcon,
  resolvePluginText,
  selectionActionsAtom,
  textUnitReaderModeAtom,
} from "@/features/plugins";
import { TextAppIcon } from "@/components/TextAppIcon";
import { useTextServices } from "@/hooks/useTextServices";
import { hasCoarsePointer } from "@/platform/environment";
import { activeTopNavAtom } from "@/state/ui";
import { useMenuCatalog } from "../hooks/useMenuLayouts";
import { useMenuItemMoves } from "../hooks/useMenuItemMoves";
import { usePrimaryNavPlacement, usePrimaryNavPlacementOffered } from "../hooks/usePrimaryNavPlacement";
import { bottomNavNameClass, bottomNavSlotClass } from "../lib/bottom-nav-slots";
import { CORE_MENU_ITEMS, coreDestination } from "../lib/menu-registry";
import {
  canMoveMenuItem,
  menuConfigAtom,
  moveMenuItem,
  pluginMenuId,
  resetSurfaceLayout,
  textAppMenuId,
  resolveMenuLayouts,
  type MenuItemRef,
  type MenuSurface,
  type SurfaceLayout,
} from "../state/menu-config";

type EditorItem = {
  id: string;
  label: string;
  caption?: string;
  icon: ReactNode;
};

/** The item being dragged, shared by every editor on the page so a
 *  destination can cross from the primary navigation to the shelf header. */
const menuDragAtom = atom<MenuItemRef | null>(null);

/** Label and icon for every item the surface can hold. Destinations carry the
 *  navigation's own name, the same one the bar and the shelf header show. */
function useEditorItems(surface: MenuSurface, ids: readonly string[]): Map<string, EditorItem> {
  const { t } = useTranslation("settings");
  const { t: tNav } = useTranslation("nav");
  const locale = useLocale();
  const headerActions = useAtomValue(headerActionsAtom);
  const selectionActions = useAtomValue(selectionActionsAtom);
  const textUnitReaderMode = useAtomValue(textUnitReaderModeAtom);
  const pluginActions = surface === "selection" ? selectionActions : headerActions;
  const textApps = useTextServices().apps;

  const describe = (id: string): EditorItem | null => {
    const destination = coreDestination(id);
    if (destination) {
      return {
        id,
        label: tNav(`header.${destination.labelKey}`),
        icon: <destination.Icon size={16} weight="regular" aria-hidden="true" />,
      };
    }
    const action = pluginActions.find((entry) => pluginMenuId(entry.key) === id);
    if (action) {
      return {
        id,
        label: contributionText(action.title),
        caption: contributionOrigin(action),
        icon: renderPluginIcon(action.icon, 16),
      };
    }
    const app = surface === "selection" ? textApps.find((entry) => textAppMenuId(entry) === id) : undefined;
    if (app) {
      return { id, label: app.label, caption: t("menus.textAppCaption"), icon: <TextAppIcon app={app} size={16} /> };
    }
    const meta = CORE_MENU_ITEMS[surface].find((item) => item.id === id);
    if (!meta) return null;
    if (meta.id === "core:navigator" && textUnitReaderMode) {
      return {
        id,
        label: resolvePluginText(textUnitReaderMode.copy.menuLabel, locale),
        icon: renderPluginIcon(textUnitReaderMode.icon, 16),
      };
    }
    return {
      id,
      label: String(t(`menus.items.${meta.labelKey}` as never)),
      icon: <meta.Icon size={16} weight="regular" aria-hidden="true" />,
    };
  };

  return new Map(
    ids
      .map(describe)
      .filter((item): item is EditorItem => item !== null)
      .map((item) => [item.id, item] as const),
  );
}

export function MenuSurfaceEditor({ surface }: { surface: MenuSurface }) {
  const { t } = useTranslation("settings");
  const [config, setConfig] = useAtom(menuConfigAtom);
  const catalog = useMenuCatalog();
  const [drag, setDrag] = useAtom(menuDragAtom);
  const { moveActions, addAction, triggerRef, announcement, zoneName } = useMenuItemMoves(surface);
  const captionIds = useId();
  // primaryNav is a row of text destinations, not icon buttons — the bar
  // renders labels with slash separators (the live look) and has no dots. A
  // phone's stands at the start of its header, or at the bottom of the screen,
  // where the names share the width and the page you are on is the darker one.
  const labelBar = surface === "primaryNav";
  const onPhone = usePrimaryNavPlacementOffered();
  const bottomBar = usePrimaryNavPlacement() === "bottom" && labelBar;
  const activeTopNav = useAtomValue(activeTopNavAtom);
  const layout: SurfaceLayout = resolveMenuLayouts(config, catalog)[surface];
  const itemById = useEditorItems(surface, catalog.known[surface]);
  // The primary navigation's resolved overflow is the pages the shelf header holds.
  const addable = labelBar ? layout.overflow.flatMap((id) => itemById.get(id) ?? []) : [];
  const full = addable.some((item) => addAction(item).disabled);

  const accepts = (zone: keyof SurfaceLayout) =>
    drag !== null && canMoveMenuItem(catalog, drag, { surface, zone, beforeId: null });

  /** Drop the dragged item into `zone`, before `beforeId` (or at the end).
   *  A move that would break a surface rule is a no-op. */
  function drop(zone: keyof SurfaceLayout, beforeId: string | null) {
    if (!drag || drag.id === beforeId) return;
    const arrangement = moveMenuItem(config, catalog, drag, { surface, zone, beforeId });
    if (arrangement?.ok) setConfig(arrangement.config);
  }

  /** Drop-target props: only a droppable drag claims the event, so the
   *  browser shows "no drop" over a surface the item cannot join. */
  const dropTarget = (zone: keyof SurfaceLayout, beforeId: string | null) => ({
    onDragOver: (event: React.DragEvent) => {
      if (accepts(zone)) event.preventDefault();
    },
    onDrop: (event: React.DragEvent) => {
      if (!accepts(zone)) return;
      event.preventDefault();
      event.stopPropagation();
      drop(zone, beforeId);
      setDrag(null);
    },
  });

  /** The item's button as the drag source; its list item is the drop target. */
  const dragSource = (id: string) => ({
    draggable: true,
    onDragStart: (event: React.DragEvent) => {
      setDrag({ surface, id });
      // WebKit refuses to start a drag without payload data.
      event.dataTransfer?.setData("text/plain", id);
      if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
    },
    onDragEnd: () => setDrag(null),
  });
  const dragging = (id: string) => drag?.surface === surface && drag.id === id;

  /** One arrangeable item: a list item holding the button that drags it and
   *  opens its moves. */
  const arrangeable = (
    item: EditorItem,
    zone: keyof SurfaceLayout,
    button: {
      trigger: ReactNode;
      className: string;
      tooltip?: string;
      label?: string;
      describedBy?: string;
      wide?: boolean;
      slot?: string;
    },
  ) => (
    <div
      role="listitem"
      key={item.id}
      {...dropTarget(zone, item.id)}
      className={cn("flex", button.slot ?? (button.wide ? "min-w-0" : "shrink-0"))}
    >
      <DropdownMenu
        trigger={button.trigger}
        triggerLabel={button.label}
        triggerTooltip={button.tooltip}
        triggerRef={triggerRef(item.id)}
        triggerProps={{ ...dragSource(item.id), "aria-describedby": button.describedBy }}
        triggerClassName={cn(
          "cursor-grab select-none rounded-control focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fg",
          button.className,
          dragging(item.id) && "opacity-40",
        )}
        className={cn(button.wide && "flex min-w-0 flex-1")}
        items={moveActions(item)}
      />
    </div>
  );

  return (
    // A phone's bar takes the whole width, its reset button a line of its own:
    // beside each other they leave no room for a full bar.
    <div className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
      {/* The bar, as it renders live: icon buttons + the dots trigger. */}
      <div
        role="list"
        aria-label={zoneName(surface, "visible")}
        {...dropTarget("visible", null)}
        className={cn(
          "flex min-h-[2.5rem] min-w-0 flex-wrap items-center rounded-surface border border-border bg-[var(--ra-main-surface-color)] px-1.5 py-1",
          bottomBar ? "flex-nowrap" : labelBar ? cn("gap-1", !onPhone && "justify-center") : "gap-0.5",
        )}
      >
        {layout.visible.map((id, index) => {
          const item = itemById.get(id);
          if (!item) return null;
          if (bottomBar) {
            const current = (coreDestination(id)?.topNav ?? id) === activeTopNav;
            return arrangeable(item, "visible", {
              wide: true,
              slot: bottomNavSlotClass(layout.visible.length),
              trigger: <span className="truncate">{item.label}</span>,
              className: cn(
                "h-12 w-full min-w-0 items-center justify-center px-1 font-sans hover:bg-fg/5",
                bottomNavNameClass(current),
              ),
            });
          }
          if (labelBar) {
            return (
              <Fragment key={id}>
                {index > 0 && (
                  <span aria-hidden="true" className="select-none font-sans text-sm text-fg-subtle/50">
                    /
                  </span>
                )}
                {arrangeable(item, "visible", {
                  trigger: item.label,
                  className:
                    "whitespace-nowrap px-1.5 py-1 pointer-coarse:py-3 font-sans text-sm font-medium text-fg hover:bg-fg/5",
                })}
              </Fragment>
            );
          }
          return arrangeable(item, "visible", {
            trigger: item.icon,
            label: item.label,
            tooltip: item.caption ? `${item.label} · ${item.caption}` : item.label,
            className:
              "h-8 w-8 shrink-0 pointer-coarse:h-11 pointer-coarse:w-10 items-center justify-center text-fg-muted hover:bg-fg/5 hover:text-fg",
          });
        })}
        {!labelBar && (
          <span aria-hidden="true" className="ml-auto flex h-8 w-8 shrink-0 items-center justify-center text-fg-subtle">
            <DotsThreeVertical size={18} weight="bold" />
          </span>
        )}
      </div>
      <Button
        size="sm"
        variant="ghost"
        className="order-last -mr-4 justify-self-end sm:order-none"
        onClick={() => resetSurfaceLayout(surface)}
      >
        {t("menus.reset")}
      </Button>

      {labelBar ? (
        <div className="flex flex-col gap-3 sm:col-span-2">
          {addable.length > 0 && (
            <div>
              <Caption id={`${captionIds}-add`} className="text-fg-subtle">
                {t(full ? "menus.addPage.full" : "menus.addPage.label")}
              </Caption>
              <div role="list" aria-labelledby={`${captionIds}-add`} className="-ml-2 flex flex-wrap gap-x-1">
                {addable.map((item) => (
                  <div role="listitem" key={item.id}>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="gap-1.5 px-2 pointer-coarse:h-11"
                      aria-label={t("menus.addPage.add", { page: item.label })}
                      {...addAction(item)}
                    >
                      <Plus size={14} aria-hidden="true" />
                      {item.label}
                    </Button>
                  </div>
                ))}
              </div>
            </div>
          )}
          <Caption className="text-fg-subtle">
            {t(hasCoarsePointer() ? "menus.primaryNavHintTouch" : "menus.primaryNavHint")}
          </Caption>
        </div>
      ) : (
        // The overflow menu, opened beneath the dots — drop here to tuck away.
        <div
          role="list"
          aria-label={zoneName(surface, "overflow")}
          {...dropTarget("overflow", null)}
          className={cn(
            "ml-auto mr-2 w-max min-w-56 max-w-[calc(100%-0.5rem)] rounded-surface border bg-[var(--ra-main-surface-color)] p-1 sm:col-span-2 sm:mr-12",
            layout.overflow.length === 0
              ? "border-dashed border-border"
              : "border-border shadow-[0_4px_16px_-6px_rgba(28,25,23,0.15)]",
          )}
        >
          {layout.overflow.map((id, index) => {
            const item = itemById.get(id);
            if (!item) return null;
            // The button is named for the item; the plugin or app it comes from describes it.
            const captionId = `${captionIds}-caption-${index}`;
            return arrangeable(item, "overflow", {
              wide: true,
              describedBy: item.caption ? captionId : undefined,
              trigger: (
                <>
                  <span className="text-fg-muted">{item.icon}</span>
                  <span className="min-w-0 flex-1 truncate font-sans text-sm text-fg">
                    {item.label}
                    {item.caption && (
                      <Caption id={captionId} aria-hidden="true" className="ml-2 inline text-fg-subtle">
                        {item.caption}
                      </Caption>
                    )}
                  </span>
                </>
              ),
              className: "w-full items-center gap-2 px-2 py-1.5 text-left hover:bg-fg/5 pointer-coarse:py-3",
            });
          })}
          {layout.overflow.length === 0 && (
            // An empty list reads as such; the dash only shows it.
            <div aria-hidden="true" className="px-2 py-1.5 text-center font-sans text-caption text-fg-subtle">
              —
            </div>
          )}
        </div>
      )}
      <p aria-live="polite" className="sr-only">
        {announcement}
      </p>
    </div>
  );
}
