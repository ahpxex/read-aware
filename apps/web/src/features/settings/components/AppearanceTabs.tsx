import { useState, type ReactNode } from "react";
import { CaretLeft } from "@phosphor-icons/react";
import { IconButton, Tabs } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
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

type AppearanceTabsProps = Omit<AppearanceControlsProps, "className"> & {
  /**
   * How the font is chosen: `page` opens the list in place of the tabs, for a
   * popover with no room for another; `field` is a dropdown with a search.
   */
  fontPicker: "page" | "field";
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
export function AppearanceTabs({ fontPicker, advancedFooter, more = [], ...controls }: AppearanceTabsProps) {
  const { t } = useTranslation(["reader", "settings"]);
  const { prefs, onChange } = controls;
  const [tab, setTab] = useState(0);
  const [subpage, setSubpage] = useState<"font" | "advanced" | null>(null);
  const back = () => setSubpage(null);
  const font = { value: prefs.fontFamily, fontWeight: prefs.fontWeight };
  const chooseFont = (fontFamily: typeof prefs.fontFamily) => onChange({ ...prefs, fontFamily });

  if (subpage === "font")
    return (
      <Subpage title={t("settings:font.label")} onBack={back}>
        <FontList {...font} onChange={chooseFont} />
      </Subpage>
    );
  if (subpage === "advanced")
    return (
      <Subpage title={t("typographyAdvanced")} onBack={back}>
        <AdvancedControls {...controls} className="pt-3" />
        {advancedFooter}
      </Subpage>
    );

  return (
    <Tabs
      variant="nav"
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
              fontField={fontPicker === "field" ? <FontField {...font} onChange={chooseFont} /> : undefined}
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
            <>
              <PageControls {...controls} />
              <ScrollHeaderFooterRow prefs={prefs} readingMode={prefs.readingMode} onChange={onChange} />
            </>
          ),
        },
        ...more,
      ]}
    />
  );
}

/** A page opened from a row of a tab, with its way back. */
function Subpage({ title, onBack, children }: { title: string; onBack: () => void; children: ReactNode }) {
  const { t } = useTranslation("reader");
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
