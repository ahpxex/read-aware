import { useAtomValue, useSetAtom } from "jotai";
import { Select, SettingsGroup, SettingsRow } from "@read-aware/ui";
import {
  chooseSelectionGlanceAtom,
  contributionOrigin,
  contributionText,
  glancingActionsAtom,
  selectionGlanceAtom,
} from "@/features/plugins";
import { useTranslation } from "@/i18n";

const NONE = "";

/** Which plugin action says what it has to say as soon as words are selected; not there while none can. */
export function SelectionGlanceChoice() {
  const { t } = useTranslation("settings");
  const actions = useAtomValue(glancingActionsAtom);
  const chosen = useAtomValue(selectionGlanceAtom);
  const choose = useSetAtom(chooseSelectionGlanceAtom);
  if (!actions.length) return null;
  const title = t("menus.glance.title");
  return (
    <SettingsGroup>
      <SettingsRow
        title={title}
        description={t("menus.glance.description")}
        control={
          <Select
            variant="row"
            ariaLabel={title}
            value={chosen?.key ?? NONE}
            options={[
              { value: NONE, label: t("menus.glance.none") },
              ...actions.map((action) => ({
                value: action.key,
                label: [action.title, ...(action.passage ? [action.passage.title] : [])]
                  .map(contributionText)
                  .join(t("menus.headerFooter.separator")),
                accessory: contributionOrigin(action),
              })),
            ]}
            onChange={(key) => choose(actions.find((action) => action.key === key)?.key ?? null)}
          />
        }
      />
    </SettingsGroup>
  );
}
