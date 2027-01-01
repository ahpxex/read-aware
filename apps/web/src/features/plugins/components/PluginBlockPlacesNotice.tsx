import { Caption } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import { contributionText } from "@/i18n/plugin-text";
import { blockPlaceLabelKey } from "../lib/block-place-labels";
import type { PluginBlockDeclaration, PluginBlockPlace } from "../lib/plugin-types";
import { BlockPlacePicture } from "./BlockPlacePicture";

/** What is only offered: the reader gives up something of ours for it, so they say so first. */
const isInstead = (place: PluginBlockPlace) => place.endsWith(":instead");

/** Before the plugin is installed: what it adds to the app's interface, and where each of its blocks will stand. */
export function PluginBlockPlacesNotice({ blocks }: { blocks: readonly PluginBlockDeclaration[] }) {
  const { t } = useTranslation("plugins");
  if (blocks.length === 0) return null;
  const words = (places: readonly PluginBlockPlace[]) =>
    places.map((place) => t(blockPlaceLabelKey(place))).join(" · ");
  return (
    <section className="flex flex-col gap-2.5" aria-label={t("settings.installConfirm.where")}>
      <Caption>{t("settings.installConfirm.where")}</Caption>
      {blocks.map(({ id, title, places }) => {
        const [first, ...others] = places;
        const also = others.filter((place) => !isInstead(place));
        const choices = others.filter(isInstead);
        return (
          <div key={id} className="flex items-center gap-3">
            <BlockPlacePicture place={first!} />
            <div className="min-w-0 font-sans text-caption leading-5 text-fg-muted">
              <p className="text-label text-fg">{contributionText(title)}</p>
              <p>
                {isInstead(first!)
                  ? t("settings.installConfirm.whereChoose", { places: words([first!]) })
                  : words([first!])}
              </p>
              {also.length > 0 && <p>{t("settings.installConfirm.whereAlso", { places: words(also) })}</p>}
              {choices.length > 0 && <p>{t("settings.installConfirm.whereChoose", { places: words(choices) })}</p>}
            </div>
          </div>
        );
      })}
      <Caption className="text-fg-subtle">{t("settings.installConfirm.whereAdjust")}</Caption>
    </section>
  );
}
