import { useAtomValue, useSetAtom } from "jotai";
import { SettingsGroup, SettingsRow, Toggle } from "@read-aware/ui";
import { contributionOrigin, contributionText, placedSectionsAtom, setSectionPlaceAtom } from "@/features/plugins";
import { useTranslation } from "@/i18n";

/** The names of the blocks that stand somewhere, for the row that opens their page. */
export function PluginSectionPlacesSummary() {
  const { t } = useTranslation("settings");
  const shown = useAtomValue(placedSectionsAtom).filter(({ places }) => places.length > 0);
  return shown.length > 0
    ? shown.map(({ section }) => contributionText(section.title)).join(t("menus.headerFooter.separator"))
    : t("menus.headerFooter.off");
}

/** Page by page, the plugins' blocks that can stand there, and whether each does. */
export function PluginSectionPlaces() {
  const { t } = useTranslation(["settings", "nav", "shelf"]);
  const sections = useAtomValue(placedSectionsAtom);
  const place = useSetAtom(setSectionPlaceAtom);
  const pages = [
    ["shelf", t("nav:header.library")],
    ["agent", t("nav:header.agent")],
    ["stats", t("nav:header.stats")],
    ["book", t("shelf:details.title")],
    ["book-end", t("menus.sections.bookEnd")],
  ] as const;
  return pages.map(([page, name]) => {
    const offered = sections.filter(({ section }) => section.places.includes(page));
    return offered.length > 0 ? (
      <SettingsGroup key={page} title={name}>
        {offered.map(({ section, places }) => {
          const title = contributionText(section.title);
          return (
            <SettingsRow
              key={section.key}
              title={title}
              description={contributionOrigin(section)}
              control={
                <Toggle
                  aria-label={title}
                  checked={places.includes(page)}
                  onChange={(shown) => place({ section, place: page, shown })}
                />
              }
            />
          );
        })}
      </SettingsGroup>
    ) : null;
  });
}
