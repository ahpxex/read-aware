import { useCallback, useMemo } from "react";
import { useTranslation } from "@/i18n";
import { usePhoneViewport } from "@read-aware/ui/media";
import { isMobileOS } from "@/platform/environment";
import type { MenuSurface } from "../state/menu-config";

/**
 * The surfaces Settings offers to arrange, and what each is called. A phone
 * shows the reader's actions in one of two bars, by its layout (upright: the
 * toolbar; turned, or a tablet: the header), so only the one in use is offered
 * and its name need not say which device it is for. A computer arranges both.
 */
export function useMenuSurfaces(): { surfaces: MenuSurface[]; surfaceName: (surface: MenuSurface) => string } {
  const { t } = useTranslation("settings");
  const phoneLayout = usePhoneViewport();
  const mobile = isMobileOS();
  const surfaces = useMemo((): MenuSurface[] => {
    const readerBars: MenuSurface[] = mobile
      ? [phoneLayout ? "readerToolbar" : "readerHeader"]
      : ["readerHeader", "readerToolbar"];
    return ["primaryNav", "shelfHeader", "agentComposer", ...readerBars, "selection", "readerComposer"];
  }, [mobile, phoneLayout]);
  const surfaceName = useCallback(
    (surface: MenuSurface) =>
      mobile && surface === "readerToolbar" ? t("menus.readerToolbar") : t(`menus.surface.${surface}`),
    [mobile, t],
  );
  return { surfaces, surfaceName };
}
