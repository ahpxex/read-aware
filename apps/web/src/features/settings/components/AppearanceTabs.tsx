import { useState, type ReactNode } from "react";
import { CaretLeft } from "@phosphor-icons/react";
import { Button, IconButton, Tabs } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import { APPEARANCE_TABS, type AppearanceTab } from "../lib/settings-navigation";
import {
  AdvancedControls,
  LayoutControls,
  PageControls,
  TextControls,
  type AppearanceControlsProps,
} from "./AppearanceControls";
import { FontField } from "./FontField";
import { FontList } from "./FontList";
import { ScrollHeaderFooterRow } from "./ScrollHeaderFooterRow";

type AppearanceTabsProps = Omit<AppearanceControlsProps, "className" | "layout"> & {
  /**
   * `panel` is a popover beside the page: controls stacked under their labels,
   * and the font's list in place of the tabs, as there is no room for another
   * popover. `page` is a settings page: rows on plates, the font a dropdown
   * with a search.
   */
  surface: "panel" | "page";
  /** The tab to start on. */
  initialTab?: AppearanceTab;
  /** What stands under the exact values. */
  advancedFooter?: ReactNode;
  /** Tabs after the shared three. */
  more?: { label: string; content: ReactNode }[];
};

/**
 * How a book whose text flows looks: its text, how the lines are set, and the
 * page, on a tab each. The exact values open in place of the tabs, with a way
 * back. The reader's panel and Settings → Reading are this one component.
 */
export function AppearanceTabs({
  surface,
  initialTab = "text",
  advancedFooter,
  more = [],
  ...shared
}: AppearanceTabsProps) {
  const { t } = useTranslation(["reader", "settings"]);
  const onPage = surface === "page";
  const controls: AppearanceControlsProps = { ...shared, layout: onPage ? "row" : "track" };
  const { prefs, onChange } = controls;
  const [tab, setTab] = useState(() => APPEARANCE_TABS.indexOf(initialTab));
  const [subpage, setSubpage] = useState<"font" | "advanced" | null>(null);
  const back = () => setSubpage(null);
  const font = { value: prefs.fontFamily, fontWeight: prefs.fontWeight };
  const chooseFont = (fontFamily: typeof prefs.fontFamily) => onChange({ ...prefs, fontFamily });

  if (subpage === "font")
    return (
      <Subpage surface={surface} title={t("settings:font.label")} onBack={back}>
        <FontList {...font} onChange={chooseFont} />
      </Subpage>
    );
  if (subpage === "advanced")
    return (
      <Subpage surface={surface} title={t("typographyAdvanced")} onBack={back}>
        <AdvancedControls {...controls} className={onPage ? undefined : "pt-3"} />
        {advancedFooter}
      </Subpage>
    );

  return (
    <Tabs
      variant={onPage ? "plain" : "nav"}
      ariaLabel={t("readingAppearance")}
      tabListClassName="border-transparent"
      activeIndex={tab}
      onActiveIndexChange={setTab}
      items={[
        {
          label: t("appearanceTab.text"),
          content: (
            <TextControls
              {...controls}
              onPickFont={() => setSubpage("font")}
              fontField={onPage ? <FontField layout="row" {...font} onChange={chooseFont} /> : undefined}
            />
          ),
        },
        {
          label: t("appearanceTab.layout"),
          content: <LayoutControls {...controls} onAdvanced={() => setSubpage("advanced")} />,
        },
        {
          label: t("appearanceTab.page"),
          content: (
            <PageControls
              {...controls}
              more={<ScrollHeaderFooterRow prefs={prefs} readingMode={prefs.readingMode} onChange={onChange} />}
            />
          ),
        },
        ...more,
      ]}
    />
  );
}

/** A page opened from a row of a tab, with its way back. */
function Subpage({
  surface,
  title,
  onBack,
  children,
}: {
  surface: AppearanceTabsProps["surface"];
  title: string;
  onBack: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation("reader");
  if (surface === "page")
    return (
      <div className="w-full">
        <Button
          variant="link"
          aria-label={t("readingAppearance")}
          className="-ml-0.75 mb-3 h-auto gap-1 text-label font-normal hover:no-underline"
          onClick={onBack}
        >
          <CaretLeft size={12} aria-hidden="true" className="text-fg-muted" />
          {title}
        </Button>
        {children}
      </div>
    );
  return (
    <div className="w-full">
      <div className="-ml-1.5 mb-1 flex items-center gap-1">
        <IconButton
          size="sm"
          label={t("readingAppearance")}
          onClick={onBack}
          icon={<CaretLeft size={16} aria-hidden="true" />}
        />
        <span className="font-sans text-sm font-medium text-fg">{title}</span>
      </div>
      {children}
    </div>
  );
}
