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
    // No taller than the title, so that nothing moves when it comes; for a finger it takes the room its reach needs.
    <Button
      size="sm"
      variant="ghost"
      className="-my-1 -mr-4 ml-auto pointer-coarse:my-0.5"
      onClick={() => resetSurfaceLayout(surface)}
    >
      {t("menus.reset")}
    </Button>
  );
}
