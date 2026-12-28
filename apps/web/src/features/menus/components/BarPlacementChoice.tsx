import { useAtom } from "jotai";
import { ChoiceGroup } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import { primaryNavPlacementAtom, readerToolbarPlacementAtom, type BarPlacement } from "../state/bar-placement";

const PLACEMENTS = { primaryNav: primaryNavPlacementAtom, readerToolbar: readerToolbarPlacementAtom };

/** Settings → Menus: whether one of a phone's bars sits at the bottom or the top. */
export function BarPlacementChoice({ surface }: { surface: keyof typeof PLACEMENTS }) {
  const { t } = useTranslation("settings");
  const [placement, setPlacement] = useAtom(PLACEMENTS[surface]);
  return (
    <ChoiceGroup<BarPlacement>
      layout="row"
      borderless
      label={t("menus.barPlacement.label")}
      value={placement}
      onChange={setPlacement}
      options={[
        { value: "bottom", label: t("menus.barPlacement.bottom") },
        { value: "top", label: t("menus.barPlacement.top") },
      ]}
    />
  );
}
