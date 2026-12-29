/**
 * The models a plugin declares it can use (llm 1.8), on its settings page.
 * Each choice follows one of the app's models until the user turns on a
 * separate one and picks it with the same control as Settings → AI. A pick
 * belongs to the current AI provider, and only the user makes it.
 */
import { useState } from "react";
import { useSetAtom } from "jotai";
import type { PluginModelChoiceDeclaration } from "@read-aware/plugin-types";
import { Button, Caption, SettingsRow, Stack, Toggle } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import { settingsSectionRequestAtom } from "@/state/ui";
import { isCatalogProvider, PROVIDER_LABELS, type AIProvider } from "@/features/ai";
import { modelChoiceLabel, pluginDisplayName, type InstalledPlugin } from "@/features/plugins";
import { ModelField } from "../components/ModelField";
import { SettingsGroup } from "../components/SettingsGroup";
import { useModelCatalog } from "../hooks/useModelCatalog";
import { usePluginModelChoices, type PluginModelChoices } from "../hooks/usePluginModelChoices";

export function PluginModelGroup({ plugin }: { plugin: InstalledPlugin }) {
  const { manifest } = plugin;
  const { t } = useTranslation("plugins");
  const setSectionRequest = useSetAtom(settingsSectionRequestAtom);
  const choices = usePluginModelChoices(manifest.id);
  const declared = manifest.modelChoices ?? [];
  const catalog = useModelCatalog(choices.provider ?? "");
  // One choice names the group itself; several sit under a shared heading.
  const single = declared.length === 1 ? declared[0] : undefined;
  const title = single ? modelChoiceLabel(manifest, single) : t("settings.models.title");
  if (!choices.provider) {
    return (
      <SettingsGroup title={title}>
        <Stack gap="sm" className="items-start">
          <Caption className="block text-fg-muted">{t("settings.models.notConfigured")}</Caption>
          <Button variant="outline" size="sm" onClick={() => setSectionRequest("ai")}>
            {t("settings.models.openAI")}
          </Button>
        </Stack>
      </SettingsGroup>
    );
  }
  return (
    <SettingsGroup
      title={title}
      description={t("settings.models.description", {
        name: pluginDisplayName(manifest),
        provider: PROVIDER_LABELS[choices.provider],
      })}
    >
      <Stack gap="lg">
        {declared.map((choice) => (
          <ModelChoiceRow
            key={`${choices.provider}:${choice.id}`}
            choice={choice}
            heading={single ? undefined : modelChoiceLabel(manifest, choice)}
            provider={choices.provider!}
            catalog={catalog}
            choices={choices}
          />
        ))}
      </Stack>
    </SettingsGroup>
  );
}

function ModelChoiceRow({
  choice,
  heading,
  provider,
  catalog,
  choices,
}: {
  choice: PluginModelChoiceDeclaration;
  heading?: string;
  provider: AIProvider;
  catalog: ReturnType<typeof useModelCatalog>;
  choices: PluginModelChoices;
}) {
  const { t } = useTranslation("plugins");
  const pick = choices.pick(choice.id);
  const roleModel = choices.roleModel(choice.role);
  // A free-text id commits on blur; a list selection commits at once.
  const [draft, setDraft] = useState<string | null>(null);
  const freeText = !isCatalogProvider(provider) && provider !== "readaware";
  const modelName = (id: string) => catalog.models.find((model) => model.id === id)?.name ?? id;
  const commitDraft = () => {
    if (draft === null) return;
    choices.choose(choice.id, draft.trim() || null);
    setDraft(null);
  };
  return (
    <Stack gap="sm">
      {heading && <h3 className="font-sans text-label font-medium text-fg">{heading}</h3>}
      <SettingsRow
        title={t("settings.models.separate")}
        description={
          pick !== undefined
            ? undefined
            : roleModel
              ? t(choice.role === "fast" ? "settings.models.followsFast" : "settings.models.followsSmart", {
                  model: modelName(roleModel),
                })
              : t("settings.models.noAppModel")
        }
        control={
          <Toggle
            aria-label={t("settings.models.separate")}
            checked={pick !== undefined}
            // Turning it on pins the model in use now, so nothing changes until a pick.
            onChange={(checked) => choices.choose(choice.id, checked ? roleModel || null : null)}
            disabled={!roleModel && pick === undefined}
          />
        }
      />
      {pick !== undefined && (
        <ModelField
          provider={provider}
          catalog={catalog}
          label={t("settings.models.model")}
          value={draft ?? pick}
          onChange={(value) => (freeText ? setDraft(value) : choices.choose(choice.id, value))}
          onBlur={commitDraft}
          placeholder={roleModel}
        />
      )}
    </Stack>
  );
}
