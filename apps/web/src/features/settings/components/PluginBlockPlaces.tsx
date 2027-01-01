import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { Select, SettingsGroup, SettingsRow, Toggle } from "@read-aware/ui";
import { contributionOrigin, contributionText, placeBlockAtom, placedBlocksAtom } from "@/features/plugins";
import {
  blockPlaceLabelKey,
  offeredAt,
  offeredBlocksAtom,
  shelfInsteadAtom,
  type PluginBlockPlace,
} from "@/features/plugins/runtime";
import { useTranslation } from "@/i18n";

/** Whether plugins offer anything the reader could give a place. */
export const useBlocksOffered = (): boolean => {
  const placed = useAtomValue(placedBlocksAtom);
  const blocks = useAtomValue(offeredBlocksAtom);
  return placed.length > 0 || blocks.some((block) => offeredAt(block, "shelf:instead"));
};

/** The names of the blocks that stand somewhere, for the row that opens their page. */
export function PluginBlockPlacesSummary() {
  const { t } = useTranslation("settings");
  const shown = useAtomValue(placedBlocksAtom).filter(({ places }) => places.length > 0);
  return shown.length > 0
    ? shown.map(({ block }) => contributionText(block.title)).join(t("menus.headerFooter.separator"))
    : t("menus.headerFooter.off");
}

/** The library page: ours, or the page of a plugin that offers itself in its place. */
function LibraryPageChoice() {
  const { t } = useTranslation("settings");
  const blocks = useAtomValue(offeredBlocksAtom).filter((block) => offeredAt(block, "shelf:instead"));
  const [chosen, setChosen] = useAtom(shelfInsteadAtom);
  if (blocks.length === 0) return null;
  const label = t("menus.sections.libraryPage");
  return (
    <SettingsRow
      title={label}
      control={
        <Select
          variant="row"
          ariaLabel={label}
          value={blocks.some(({ key }) => key === chosen) ? chosen! : ""}
          onChange={(key) => setChosen(key || null)}
          options={[
            { value: "", label: t("menus.sections.ours") },
            ...blocks.map(({ key, title }) => ({ value: key, label: contributionText(title) })),
          ]}
        />
      }
    />
  );
}

/** Page by page, the plugins' blocks that can stand there, and whether each does. */
export function PluginBlockPlaces() {
  const { t } = useTranslation(["settings", "nav", "shelf", "plugins"]);
  const placed = useAtomValue(placedBlocksAtom);
  const place = useSetAtom(placeBlockAtom);
  const instead = useAtomValue(offeredBlocksAtom).some((block) => offeredAt(block, "shelf:instead"));
  const pages: readonly (readonly [name: string, places: readonly PluginBlockPlace[]])[] = [
    [t("nav:header.library"), ["shelf.wall:above", "shelf.wall:start", "shelf.wall:end"]],
    [t("nav:header.agent"), ["agent:below"]],
    [t("nav:header.stats"), ["stats:above"]],
    [t("shelf:details.title"), ["book:below"]],
    [t("plugins:blockPlaces.bookEnd"), ["book-end:below"]],
  ];
  return pages.map(([name, here], index) => {
    const offered = placed.flatMap(({ block, places }) =>
      here.flatMap((where) => (offeredAt(block, where) ? [{ block, where, stands: places.includes(where) }] : [])),
    );
    const choice = index === 0 && instead;
    return offered.length > 0 || choice ? (
      <SettingsGroup key={name} title={name}>
        {choice && <LibraryPageChoice />}
        {offered.map(({ block, where, stands }) => {
          const title = contributionText(block.title);
          const side = here.length > 1 ? t(`plugins:${blockPlaceLabelKey(where)}`) : null;
          return (
            <SettingsRow
              key={`${block.key} ${where}`}
              title={title}
              description={[side, contributionOrigin(block)].filter(Boolean).join(" · ")}
              control={
                <Toggle
                  aria-label={side ? `${title} · ${side}` : title}
                  checked={stands}
                  onChange={(shown) => place({ block, place: where, shown })}
                />
              }
            />
          );
        })}
      </SettingsGroup>
    ) : null;
  });
}
