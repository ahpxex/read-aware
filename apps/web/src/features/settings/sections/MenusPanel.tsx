/**
 * Settings → Menus: arrange the customizable surfaces (primary navigation,
 * shelf header, reader header, the phone reader toolbar, selection menu) and
 * the reader header/footer strips by dragging items between zones, or with
 * each item's menu of moves from the keyboard, a screen reader or touch.
 * (docs/plugins/plugin-system.md §7).
 */
import { useTranslation } from "@/i18n";
import { HeaderFooterEditor, HeaderFooterEnabledToggle, ReaderToolbarPlacementChoice } from "@/features/menus";
import { MenuSurfaceEditor } from "@/features/menus/components/MenuSurfaceEditor";
import type { MenuSurface } from "@/features/menus/state/menu-config";
import { SettingsGroup } from "../components/SettingsGroup";
import { SettingsPage } from "../components/SettingsPage";

const SURFACES: MenuSurface[] = ["primaryNav", "shelfHeader", "readerHeader", "readerToolbar", "selection"];

export function MenusPanel() {
  const { t } = useTranslation("settings");
  return (
    <SettingsPage title={t("menus.title")} description={t("menus.description")}>
      {SURFACES.map((surface) => (
        <SettingsGroup key={surface} title={t(`menus.surface.${surface}` as never)}>
          {surface === "readerToolbar" && (
            <div className="mb-4">
              <ReaderToolbarPlacementChoice />
            </div>
          )}
          <MenuSurfaceEditor surface={surface} />
        </SettingsGroup>
      ))}
      <SettingsGroup title={t("menus.headerFooter.title")} aside={<HeaderFooterEnabledToggle />}>
        <HeaderFooterEditor />
      </SettingsGroup>
    </SettingsPage>
  );
}
