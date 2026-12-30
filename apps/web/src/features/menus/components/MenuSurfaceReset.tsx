import { useAtomValue } from "jotai";
import { Button } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import { useMenuCatalog } from "../hooks/useMenuLayouts";
import { isSurfaceArranged, menuConfigAtom, resetSurfaceLayout, type MenuSurface } from "../state/menu-config";

/** Beside a surface's title, once its layout is no longer the default one. */
export function MenuSurfaceReset({ surface }: { surface: MenuSurface }) {
  const { t } = useTranslation("settings");
  const config = useAtomValue(menuConfigAtom);
  const catalog = useMenuCatalog();
  if (!isSurfaceArranged(config, catalog, surface)) return null;
  return (
    <Button size="xs" variant="outline" onClick={() => resetSurfaceLayout(surface)}>
      {t("menus.reset")}
    </Button>
  );
}
