import { Fragment, useCallback } from "react";
import { ArrowCounterClockwise } from "@phosphor-icons/react";
import { useAtomValue } from "jotai";
import { Button, IconButton, InlineError, Kbd, SettingsRow } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { pageTurnSettingsAtom, shortcutBindingsAtom } from "@/state/ui";
import { isAndroid } from "@/platform/environment";
import { useLocale, useTranslation } from "@/i18n";
import { contributionOrigin, contributionText, resolvePluginText } from "@/i18n/plugin-text";
import { resolveReaderModeUnit } from "@/features/plugins/lib/reader-mode";
import {
  pluginCommandsAtom,
  selectionActionsAtom,
  textUnitReaderModeAtom,
} from "@/features/plugins/state/plugin-store";
import { SettingsGroup } from "../components/SettingsGroup";
import { SettingsPage } from "../components/SettingsPage";
import { useShortcutRecorder } from "../hooks/useShortcutRecorder";
import { useShortcutPreferences } from "../hooks/useShortcutPreferences";
import { shortcutRowsAtom } from "../state/shortcut-state";
import { shortcutConflicts } from "../lib/shortcut-catalog";
import {
  EDITABLE_SHORTCUTS,
  INFO_SHORTCUTS,
  type InfoShortcut,
  chordToTokens,
  infoShortcutKeys,
  pluginShortcutId,
  resolveBinding,
  resolvePluginBinding,
  type KeyChord,
  type ShortcutCategory,
  type ShortcutId,
} from "../lib/shortcuts";

const CATEGORIES: ShortcutCategory[] = ["Global", "Reading", "TextUnitMode", "Selection", "Overlays"];

/** One line of keys after another is a list to look things up in: closer than
 *  the settings of a page, and a fingertip apart where a finger presses them. */
const ROW_CLASS = "py-1.5 pointer-coarse:py-3";

/** Catalog keys for what a category's title does not say. */
const CATEGORY_DESCRIPTION_KEYS: Partial<Record<ShortcutCategory, string>> = {
  Selection: "shortcuts.categoryDescriptions.selection",
};

function KeyTokens({ tokens }: { tokens: string[] }) {
  return (
    <span className="flex items-center gap-1">
      {tokens.map((token, index) => (
        <Fragment key={index}>
          {index > 0 && <span className="px-0.5 text-eyebrow text-fg-subtle">+</span>}
          <Kbd>{token}</Kbd>
        </Fragment>
      ))}
    </span>
  );
}

export function ShortcutsPanel() {
  const { t } = useTranslation("settings");
  const locale = useLocale();
  const bindings = useAtomValue(shortcutBindingsAtom);
  const textUnitMode = useAtomValue(textUnitReaderModeAtom);
  const selectionActions = useAtomValue(selectionActionsAtom);
  const pluginCommands = useAtomValue(pluginCommandsAtom);
  const rows = useAtomValue(shortcutRowsAtom);
  const { volumeKeyDirection } = useAtomValue(pageTurnSettingsAtom);
  const lookupAvailable = selectionActions.some((action) => action.role === "lookup");
  const { busy, rebind, reset, resetAll } = useShortcutPreferences();
  // Preference intents report their own failures (toast + log) and resolve to a flag.
  const capture = useCallback(
    (id: ShortcutId, chord: KeyChord) => {
      void rebind(id, chord);
    },
    [rebind],
  );
  const { recordingId, startRecording, cancel } = useShortcutRecorder(capture);
  const activePluginIds = new Set(pluginCommands.map((command) => pluginShortcutId(command.key)));
  const dormant = Object.entries(bindings).filter(
    ([id]) => id.startsWith("plugin:") && !activePluginIds.has(id as `plugin:${string}`),
  );

  const hasOverrides = Object.keys(bindings).length > 0;
  const defaultModeUnit = textUnitMode ? resolveReaderModeUnit(textUnitMode, textUnitMode.defaultUnitId) : null;

  function shortcutLabel(id: ShortcutId | InfoShortcut["id"]): string {
    if (id.startsWith("plugin:")) {
      const command = pluginCommands.find((entry) => pluginShortcutId(entry.key) === id);
      return command ? contributionText(command.title) : id;
    }
    if (textUnitMode && defaultModeUnit) {
      if (id === "reader-mode-next-unit") {
        return resolvePluginText(defaultModeUnit.nextLabel, locale);
      }
      if (id === "reader-mode-prev-unit") {
        return resolvePluginText(defaultModeUnit.previousLabel, locale);
      }
      if (id === "reader-mode-volume-keys") {
        return resolvePluginText(textUnitMode.copy.shortcuts.volumeKeys, locale);
      }
    }
    return String(t(`shortcuts.actions.${id}` as never));
  }

  /** The recorder button's name: what it rebinds, then the text it shows. */
  function rebindName(label: string, binding: KeyChord | null | undefined, recording: boolean) {
    const shown = recording
      ? t("shortcuts.recording")
      : binding
        ? chordToTokens(binding).join(" + ")
        : t("shortcuts.notSet");
    return `${t("shortcuts.rebind", { label })}: ${shown}`;
  }

  function conflictNotice(id: ShortcutId) {
    const row = rows.find((row) => row.id === id);
    const conflicts = row ? shortcutConflicts(row, rows) : [];
    return conflicts.length ? (
      <InlineError compact>
        {t("shortcuts.conflictInactive", {
          label: conflicts.map((row) => shortcutLabel(row.id)).join(", "),
        })}
      </InlineError>
    ) : undefined;
  }

  return (
    <SettingsPage title={t("shortcuts.title")} description={t("shortcuts.description")}>
      {CATEGORIES.map((category) => {
        const modeCategoryAvailable = category !== "TextUnitMode" || textUnitMode !== null;
        const editable = modeCategoryAvailable
          ? EDITABLE_SHORTCUTS.filter(
              (shortcut) => shortcut.category === category && (shortcut.id !== "selection-look-up" || lookupAvailable),
            )
          : [];
        const info = INFO_SHORTCUTS.filter(
          (shortcut) =>
            modeCategoryAvailable && shortcut.category === category && (!shortcut.androidOnly || isAndroid()),
        );
        if (!editable.length && !info.length) return null;

        const descriptionKey = CATEGORY_DESCRIPTION_KEYS[category];
        const categoryTitle =
          category === "TextUnitMode" && textUnitMode
            ? resolvePluginText(textUnitMode.copy.title, locale)
            : String(t(`shortcuts.categories.${category}` as never));
        const categoryDescription =
          category === "TextUnitMode" && textUnitMode
            ? resolvePluginText(textUnitMode.copy.shortcuts.description, locale)
            : descriptionKey
              ? String(t(descriptionKey as never))
              : undefined;

        return (
          <SettingsGroup key={category} title={categoryTitle} hint={categoryDescription}>
            {editable.map((shortcut) => {
              const binding = resolveBinding(shortcut.id, bindings);
              const overridden = bindings[shortcut.id] !== undefined;
              const recording = recordingId === shortcut.id;
              const label = shortcutLabel(shortcut.id);

              return (
                <SettingsRow
                  className={ROW_CLASS}
                  key={shortcut.id}
                  title={label}
                  description={conflictNotice(shortcut.id)}
                  control={
                    <span className="flex items-center gap-1.5">
                      {/* oxlint-disable-next-line react/forbid-elements -- shortcut recorder keycap that captures the next chord */}
                      <button
                        type="button"
                        aria-label={rebindName(label, binding, recording)}
                        disabled={busy}
                        onClick={() => {
                          if (recording) {
                            cancel();
                            return;
                          }
                          startRecording(shortcut.id);
                        }}
                        className={cn(
                          // Its fill reaches past the keys; the keys end where the other rows' do.
                          "-my-1 rounded-control px-2 py-1 text-left last:-mr-2 transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fg",
                          recording ? "bg-fill" : "hover:bg-fill",
                        )}
                      >
                        {recording ? (
                          <span className="flex items-center gap-1.5">
                            <span
                              aria-hidden="true"
                              className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-fg-subtle"
                            />
                            <span className="font-sans text-label text-fg-muted">{t("shortcuts.recording")}</span>
                          </span>
                        ) : (
                          <KeyTokens tokens={chordToTokens(binding)} />
                        )}
                      </button>
                      {overridden && !recording && (
                        <IconButton
                          label={t("shortcuts.reset", { label })}
                          size="sm"
                          className="-my-1"
                          onClick={() => void reset(shortcut.id)}
                          disabled={busy}
                          icon={<ArrowCounterClockwise size={14} aria-hidden="true" />}
                        />
                      )}
                    </span>
                  }
                />
              );
            })}

            {info.map((shortcut) => (
              <SettingsRow
                className={ROW_CLASS}
                key={shortcut.id}
                title={shortcutLabel(shortcut.id)}
                control={<KeyTokens tokens={infoShortcutKeys(shortcut, volumeKeyDirection)} />}
              />
            ))}
          </SettingsGroup>
        );
      })}

      {pluginCommands.length > 0 && (
        <SettingsGroup title={String(t("shortcuts.categories.Plugins" as never))}>
          {pluginCommands.map((command) => {
            const id = pluginShortcutId(command.key);
            const binding = resolvePluginBinding(id, bindings, command.defaultShortcut);
            const overridden = bindings[id] !== undefined;
            const recording = recordingId === id;

            return (
              <SettingsRow
                className={ROW_CLASS}
                key={command.key}
                title={contributionText(command.title)}
                description={conflictNotice(id) ?? contributionOrigin(command)}
                control={
                  <span className="flex items-center gap-1.5">
                    {/* oxlint-disable-next-line react/forbid-elements -- shortcut recorder keycap that captures the next chord */}
                    <button
                      type="button"
                      aria-label={rebindName(contributionText(command.title), binding, recording)}
                      disabled={busy}
                      onClick={() => {
                        if (recording) {
                          cancel();
                          return;
                        }
                        startRecording(id);
                      }}
                      className={cn(
                        // Its fill reaches past the keys; the keys end where the other rows' do.
                        "-my-1 rounded-control px-2 py-1 text-left last:-mr-2 transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fg",
                        recording ? "bg-fill" : "hover:bg-fill",
                      )}
                    >
                      {recording ? (
                        <span className="flex items-center gap-1.5">
                          <span
                            aria-hidden="true"
                            className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-fg-subtle"
                          />
                          <span className="font-sans text-label text-fg-muted">{t("shortcuts.recording")}</span>
                        </span>
                      ) : binding ? (
                        <KeyTokens tokens={chordToTokens(binding)} />
                      ) : (
                        <span className="font-sans text-label text-fg-subtle">{t("shortcuts.notSet")}</span>
                      )}
                    </button>
                    {overridden && !recording && (
                      <IconButton
                        label={t("shortcuts.reset", { label: contributionText(command.title) })}
                        size="sm"
                        className="-my-1"
                        onClick={() => void reset(id)}
                        disabled={busy}
                        icon={<ArrowCounterClockwise size={14} aria-hidden="true" />}
                      />
                    )}
                  </span>
                }
              />
            );
          })}
        </SettingsGroup>
      )}

      {dormant.length > 0 && (
        <SettingsGroup title={t("shortcuts.unavailable")}>
          {dormant.map(([id, binding]) => (
            <SettingsRow
              className={ROW_CLASS}
              key={id}
              title={<span className="[overflow-wrap:anywhere]">{id.slice(7)}</span>}
              control={
                <span className="flex items-center gap-1.5">
                  {binding && <KeyTokens tokens={chordToTokens(binding)} />}
                  <IconButton
                    label={t("shortcuts.reset", { label: id.slice(7) })}
                    size="sm"
                    className="-my-1"
                    disabled={busy}
                    onClick={() => void reset(id as ShortcutId)}
                    icon={<ArrowCounterClockwise size={14} aria-hidden="true" />}
                  />
                </span>
              }
            />
          ))}
        </SettingsGroup>
      )}

      {hasOverrides && (
        <Button variant="link" disabled={busy} onClick={() => void resetAll()}>
          {t("shortcuts.resetAll")}
        </Button>
      )}
    </SettingsPage>
  );
}
