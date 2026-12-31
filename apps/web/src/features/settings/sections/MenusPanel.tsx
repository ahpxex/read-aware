/**
 * Settings → Customize: which bar is where, each opening a page of its own that
 * arranges it (primary navigation, shelf header, reader header, the phone
 * reader toolbar, selection menu, the message fields of the Agent page and a
 * book's chat, and the reader's header and footer strips), and where plugins'
 * blocks stand on the app's pages.
 * (docs/plugins/plugin-system.md §7).
 */
import { Trans } from "react-i18next";
import { useAtomValue } from "jotai";
import { SettingsGroup, SettingsRow } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import {
  BarPlacementChoice,
  HeaderFooterEditor,
  HeaderFooterReset,
  HeaderFooterSummary,
  MenuSurfaceEditor,
  MenuSurfaceReset,
  MenuSurfaceSummary,
  ShelfBarsPicture,
  holdsQuestions,
  useMenuSurfaces,
  usePrimaryNavPlacementOffered,
} from "@/features/menus";
import { placedSectionsAtom } from "@/features/plugins";
import { hasCoarsePointer } from "@/platform/environment";
import { PluginSectionPlaces, PluginSectionPlacesSummary } from "../components/PluginSectionPlaces";
import { SelectionGlanceChoice } from "../components/SelectionGlanceChoice";
import { SettingsLink } from "../components/SettingsLink";
import { SettingsPage } from "../components/SettingsPage";
import { useSettingsPageLabel } from "../hooks/useSettingsPageLabel";
import type { SettingsSubpageId } from "../lib/settings-navigation";
import { useSettingsNavigation } from "../state/settings-navigation-context";

type BarPage = Extract<SettingsSubpageId, `menus/${string}`>;
type BarSurface = Parameters<typeof MenuSurfaceEditor>[0]["surface"];

/** The surfaces outside a book, the Agent page's message field among them. */
const ON_SHELF: ReadonlySet<BarSurface> = new Set(["primaryNav", "shelfHeader", "agentComposer"]);

export function MenusPanel() {
  const { location } = useSettingsNavigation();
  if (location === "menus/headerFooter") return <HeaderFooterPage />;
  if (location === "menus/sections") return <SectionsPage />;
  if (location?.startsWith("menus/")) {
    const surface = location.slice("menus/".length) as BarSurface;
    return <BarPageView key={surface} surface={surface} />;
  }
  return <BarsOverview />;
}

function BarsOverview() {
  const { t } = useTranslation("settings");
  const { surfaces } = useMenuSurfaces();
  const { open } = useSettingsNavigation();
  const pageLabel = useSettingsPageLabel();
  const sectionsOffered = useAtomValue(placedSectionsAtom).length > 0;
  const row = (page: BarPage, summary: React.ReactNode) => (
    <SettingsRow
      key={page}
      title={pageLabel(page)}
      control={summary}
      opens={{ onClick: () => open(page), "data-settings-page": page }}
    />
  );
  const surfaceRows = (group: readonly BarSurface[]) =>
    group.map((surface) => row(`menus/${surface}`, <MenuSurfaceSummary surface={surface} />));
  const onShelf: BarSurface[] = surfaces.filter((surface) => ON_SHELF.has(surface));
  return (
    <SettingsPage
      title={t("menus.title")}
      opening={
        <>
          <p className="mb-3 font-sans text-caption text-fg-subtle">{t("menus.description")}</p>
          <ShelfBarsPicture onOpen={(surface) => open(`menus/${surface}`)} />
        </>
      }
    >
      <SettingsGroup title={t("menus.onShelf")}>{surfaceRows(onShelf)}</SettingsGroup>
      <SettingsGroup title={t("menus.whileReading")}>
        {surfaceRows(surfaces.filter((surface) => !onShelf.includes(surface)))}
        {row("menus/headerFooter", <HeaderFooterSummary />)}
      </SettingsGroup>
      {sectionsOffered && (
        <SettingsGroup title={t("sections.plugins")}>
          {row("menus/sections", <PluginSectionPlacesSummary />)}
        </SettingsGroup>
      )}
    </SettingsPage>
  );
}

function BarPageView({ surface }: { surface: BarSurface }) {
  const { t } = useTranslation("settings");
  const pageLabel = useSettingsPageLabel();
  const navPlacementOffered = usePrimaryNavPlacementOffered();
  return (
    <SettingsPage
      title={pageLabel(`menus/${surface}`)}
      description={
        <>
          {t(hasCoarsePointer() ? "menus.arrangeTouch" : "menus.arrange")}
          {surface === "primaryNav" && <span className="block">{t("menus.primaryNavHint")}</span>}
          {holdsQuestions(surface) && (
            <span className="block">
              <Trans
                ns="settings"
                i18nKey="menus.questionsHint"
                components={{ questions: <SettingsLink page="ai/questions" /> }}
              />
            </span>
          )}
        </>
      }
      actions={<MenuSurfaceReset surface={surface} />}
    >
      {(surface === "readerToolbar" || (surface === "primaryNav" && navPlacementOffered)) && (
        <SettingsGroup title={t("appearance.display")}>
          <BarPlacementChoice surface={surface} />
        </SettingsGroup>
      )}
      {surface === "selection" && <SelectionGlanceChoice />}
      <MenuSurfaceEditor surface={surface} />
    </SettingsPage>
  );
}

function HeaderFooterPage() {
  const pageLabel = useSettingsPageLabel();
  return (
    <SettingsPage title={pageLabel("menus/headerFooter")} actions={<HeaderFooterReset />}>
      <HeaderFooterEditor />
    </SettingsPage>
  );
}

function SectionsPage() {
  const pageLabel = useSettingsPageLabel();
  return (
    <SettingsPage title={pageLabel("menus/sections")}>
      <PluginSectionPlaces />
    </SettingsPage>
  );
}
