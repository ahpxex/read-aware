/**
 * Settings → Menus: arrange the customizable surfaces (primary navigation,
 * shelf header, reader header, the phone reader toolbar, selection menu) and
 * the reader header/footer strips by dragging items between zones, or with
 * each item's menu of moves from the keyboard, a screen reader or touch.
 * (docs/plugins/plugin-system.md §7).
 */
import { useTranslation } from "@/i18n";
import {
  BarPlacementChoice,
  HeaderFooterControls,
  HeaderFooterEditor,
  MenuSurfaceReset,
  useMenuSurfaces,
  usePrimaryNavPlacementOffered,
} from "@/features/menus";
import { MenuSurfaceEditor } from "@/features/menus/components/MenuSurfaceEditor";
import { hasCoarsePointer } from "@/platform/environment";
import { SettingsGroup } from "../components/SettingsGroup";
import { SettingsPage } from "../components/SettingsPage";

export function MenusPanel() {
  const { t } = useTranslation("settings");
  const { surfaces, surfaceName } = useMenuSurfaces();
  const navPlacementOffered = usePrimaryNavPlacementOffered();
  return (
    <SettingsPage
      title={t("menus.title")}
      description={t(hasCoarsePointer() ? "menus.descriptionTouch" : "menus.description")}
    >
      {surfaces.map((surface) => (
        <SettingsGroup key={surface} title={surfaceName(surface)} aside={<MenuSurfaceReset surface={surface} />}>
          {(surface === "readerToolbar" || (surface === "primaryNav" && navPlacementOffered)) && (
            <div className="mb-4">
              <BarPlacementChoice surface={surface} />
            </div>
          )}
          <MenuSurfaceEditor surface={surface} />
        </SettingsGroup>
      ))}
      <SettingsGroup title={t("menus.headerFooter.title")} aside={<HeaderFooterControls />}>
        <HeaderFooterEditor />
      </SettingsGroup>
    </SettingsPage>
  );
}
