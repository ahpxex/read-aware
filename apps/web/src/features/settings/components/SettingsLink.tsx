import type { ReactNode } from "react";
import type { CoreSettingsSectionId } from "@/state/ui";
import type { AppearanceTab, SettingsSubpageId } from "../lib/settings-navigation";
import { useSettingsNavigation } from "../state/settings-navigation-context";

type SettingsLinkProps = {
  page: CoreSettingsSectionId | SettingsSubpageId;
  /** The tab to open the page on (Reading). */
  tab?: AppearanceTab;
  /** The page's name as the sentence has it; `Trans` puts it here. */
  children?: ReactNode;
};

/**
 * The name of another settings page inside a sentence, which leads there. It
 * looks as `KeyLink` does.
 */
export function SettingsLink({ page, tab, children }: SettingsLinkProps) {
  const { open } = useSettingsNavigation();
  return (
    // oxlint-disable-next-line react/forbid-elements -- a word of a sentence, in its size and color; Button is a box with a height and a weight of its own
    <button
      type="button"
      className="touch-target rounded-mark underline underline-offset-4 transition-colors hover:text-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fg"
      onClick={() => open(page, tab)}
    >
      {children}
    </button>
  );
}
