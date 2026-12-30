import { Fragment, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  Button,
  Checkbox,
  CheckboxGroup,
  ChoiceGroup,
  DateField,
  IconButton,
  Plate,
  Select,
  SettingsRow,
  Stack,
  TextArea,
  TextField,
  TimeField,
  Toggle,
} from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { X } from "@phosphor-icons/react";
import { PluginFormLockContext, usePluginFormDraft } from "../hooks/usePluginFormDraft";
import { usePluginFieldRows } from "../hooks/usePluginSurface";
import { useLocale, useTranslation } from "@/i18n";
import { describeError } from "@/i18n/describe-error";
import { createLogger } from "@/platform/logger";
import { usePluginFieldOptions } from "../hooks/usePluginFieldOptions";
import { contributionText } from "@/i18n/plugin-text";
import { pluginFormFieldLayout } from "../lib/plugin-view-layout";
import { pluginFormFieldVisible } from "../lib/plugin-form-validation";
import { renderPluginIcon } from "../lib/plugin-icons";
import type { PluginFormField, PluginFormValues, PluginFormView, PluginText } from "../lib/plugin-types";
import { PluginSelectControl, PluginTextControl } from "./PluginFormControls";
import type { PluginResultRunner } from "./plugin-view-types";

const log = createLogger("plugins");

type PluginFormViewBodyProps = {
  view: PluginFormView;
  busy: boolean;
  onResult: PluginResultRunner;
};

type SecretFieldProps = {
  field: Extract<PluginFormField, { kind: "secret" }>;
  adapter: PluginFormView["secrets"];
  /** Signals key changes so dependent state (dynamic voice lists) refreshes. */
  onChanged?: () => void;
  error?: string;
};

/**
 * A credential field over the form's secret adapter. The stored value is
 * never echoed: the input holds only the CURRENT draft, a masked placeholder
 * says "configured", and saving clears the draft back to that state. Blur
 * persists a non-empty draft; Clear removes the stored secret.
 */
function PluginSecretField({ field, adapter, onChanged, error }: SecretFieldProps) {
  const { t } = useTranslation("plugins");
  const [configured, setConfigured] = useState(false);
  const [draft, setDraft] = useState("");
  /** The last secret-store failure, shown on the field until an action succeeds. */
  const [failure, setFailure] = useState<string | undefined>();
  const locked = useContext(PluginFormLockContext);
  const rows = usePluginFieldRows();

  useEffect(() => {
    let cancelled = false;
    if (!adapter) return;
    // `then(() => …)` so a plugin adapter that throws synchronously lands in the
    // same failure path as a rejected promise.
    void Promise.resolve()
      .then(() => adapter.has(field.id))
      .then(
        (has) => {
          if (cancelled) return;
          setConfigured(has);
          setFailure(undefined);
        },
        (cause: unknown) => {
          log.error("reading a plugin secret failed", cause);
          // "Not configured" would be a guess: say the check failed instead.
          if (!cancelled) setFailure(describeError(cause, { fallback: t("viewer.secretReadFailed") }).body);
        },
      );
    return () => {
      cancelled = true;
    };
  }, [adapter, field.id, t]);

  const save = () => {
    const value = draft.trim();
    if (locked || !adapter || !value) return;
    void Promise.resolve()
      .then(() => adapter.set(field.id, value))
      .then(
        () => {
          setConfigured(true);
          setDraft("");
          setFailure(undefined);
          onChanged?.();
        },
        (cause: unknown) => {
          log.error("saving a plugin secret failed", cause);
          // The draft stays in the field so the user can retry without retyping.
          setFailure(describeError(cause, { fallback: t("viewer.secretSaveFailed") }).body);
        },
      );
  };

  // A secret typed before the form locked never saved: disabling the focused
  // field need not blur it. Save it when the lock lifts, through the adapter of
  // the form rebuilt after it.
  const wasLocked = useRef(locked);
  useLayoutEffect(() => {
    if (wasLocked.current && !locked) save();
    wasLocked.current = locked;
  });

  const clear = () => {
    if (locked || !adapter) return;
    void Promise.resolve()
      .then(() => adapter.remove(field.id))
      .then(
        () => {
          setConfigured(false);
          setFailure(undefined);
          onChanged?.();
        },
        (cause: unknown) => {
          log.error("clearing a plugin secret failed", cause);
          setFailure(describeError(cause, { fallback: t("viewer.secretClearFailed") }).body);
        },
      );
  };

  const clearable = configured && !draft && Boolean(adapter);
  const input = (
    <PluginTextControl
      label={contributionText(field.label)}
      type="password"
      className="min-w-0 flex-1"
      placeholder={configured ? t("viewer.secretConfigured") : field.placeholder && contributionText(field.placeholder)}
      helper={field.helperText && contributionText(field.helperText)}
      // Validation from the form wins; a secret-store failure shows otherwise.
      error={error ?? failure}
      value={draft}
      disabled={!adapter}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={save}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          save();
        }
      }}
      trailingAction={
        rows && clearable ? (
          <IconButton size="sm" label={t("viewer.secretClear")} icon={<X size={13} />} onClick={clear} />
        ) : undefined
      }
    />
  );
  if (rows) return input;
  return (
    <Stack direction="horizontal" gap="sm" align="end">
      {input}
      {clearable && (
        <Button
          size="sm"
          variant="ghost"
          // Sit on the input's baseline row, above its helper text.
          className={field.helperText ? "mb-6" : undefined}
          onClick={clear}
        >
          {t("viewer.secretClear")}
        </Button>
      )}
    </Stack>
  );
}

type DynamicSelectProps = {
  field: Extract<PluginFormField, { kind: "select" }>;
  value: string;
  values: PluginFormValues;
  resolve: PluginFormView["resolveOptions"];
  /** Bumped when out-of-band inputs (stored secrets) change. */
  revision?: number;
  error?: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
};

/** Sentinel option that switches a dynamic select into free text entry. */
// A literal NUL, written as an escape: a raw one in the source makes the
// whole file binary to git and grep.
const MANUAL_ENTRY = "\u0000manual-entry";

/**
 * A select whose options the plugin resolves at runtime. While the source
 * yields options the field is a Select (the stored value stays selectable
 * even when the list no longer contains it, and an "enter manually" entry
 * offers the way out — a catalog is rarely the whole truth); when the source
 * errors or lists nothing, the field falls back to free text input so the
 * value can always be typed. The fallback never swaps out from under an
 * active edit — a focused text input keeps its form until blur.
 *
 * `allowManualEntry: false` turns both of those off: the list IS the set of
 * acceptable values (a theme, an installed font), so typing one is
 * meaningless and an empty list means there is nothing to pick — offering a
 * text box there would only invite a value the write path will reject.
 */
function PluginDynamicSelectField({
  field,
  value,
  values,
  resolve,
  revision,
  error,
  onChange,
  onBlur,
}: DynamicSelectProps) {
  const { t } = useTranslation("plugins");
  const [editing, setEditing] = useState(false);
  // True only when editing was entered through the manual-entry option, so
  // the text input can take focus without stealing it in the empty-list case.
  const [manualEntry, setManualEntry] = useState(false);
  const resolved = usePluginFieldOptions({
    fieldId: field.id,
    values,
    resolve,
    revision,
  });

  const options =
    resolved ??
    field.options.map((option) => ({
      value: option.value,
      label: contributionText(option.label),
    }));
  const manualAllowed = field.kind === "select" && field.allowManualEntry !== false;
  if (!manualAllowed) {
    return (
      <PluginSelectControl
        label={contributionText(field.label)}
        helper={field.helperText && contributionText(field.helperText)}
        error={error}
        placeholder={t("viewer.selectPlaceholder")}
        options={
          options.some((option) => option.value === value) || value === ""
            ? options
            : [{ value, label: value }, ...options]
        }
        value={value}
        disabled={options.length === 0}
        onChange={onChange}
      />
    );
  }
  if (options.length === 0 || editing) {
    return (
      <PluginTextControl
        label={contributionText(field.label)}
        helper={field.helperText && contributionText(field.helperText)}
        error={error}
        placeholder={t("viewer.enterManually")}
        value={value}
        autoFocus={manualEntry}
        onChange={(event) => onChange(event.target.value)}
        onFocus={() => setEditing(true)}
        onBlur={() => {
          setEditing(false);
          setManualEntry(false);
          onBlur?.();
        }}
      />
    );
  }

  const listed = options.some((option) => option.value === value);
  return (
    <PluginSelectControl
      label={contributionText(field.label)}
      helper={field.helperText && contributionText(field.helperText)}
      error={error}
      placeholder={t("viewer.selectPlaceholder")}
      options={[
        ...(listed || value === "" ? options : [{ value, label: value }, ...options]),
        { value: MANUAL_ENTRY, label: t("viewer.enterManually") },
      ]}
      value={value}
      onChange={(next) => {
        if (next === MANUAL_ENTRY) {
          setManualEntry(true);
          setEditing(true);
          return;
        }
        onChange(next);
      }}
    />
  );
}

/** A row's description, replaced by the field's validation message when it has one. */
function rowDescription(helper: string | undefined, error: string | undefined) {
  if (!error) return helper;
  return <span className="text-danger">{error}</span>;
}

/** Fields that are a row of a plate by themselves; the rest take its width under their label. */
const ROW_KINDS: ReadonlySet<PluginFormField["kind"]> = new Set(["text", "secret", "select", "choice"]);

export function PluginFormViewBody({ view, busy, onResult }: PluginFormViewBodyProps) {
  const { t } = useTranslation("plugins");
  const locale = useLocale();
  const { values, errors, updateValue, submit, flush, reactive, locked } = usePluginFormDraft(view, onResult);
  // Bumped when a secret field writes/clears, so state that depends on
  // stored credentials (dynamic option lists) knows to re-resolve.
  const [secretsRevision, setSecretsRevision] = useState(0);
  const plated = usePluginFieldRows();
  const visibleFields = view.fields.filter((field) => pluginFormFieldVisible(field, values));

  /** What a row says beside its control: on a settings page its help stands behind the mark, elsewhere under the name. */
  const rowHelp = (text: PluginText | undefined, error: string | undefined) => {
    const helper = text && contributionText(text);
    return plated
      ? { hint: helper, description: rowDescription(undefined, error) }
      : { description: rowDescription(helper, error) };
  };

  /** A short value: the app's settings row, label left and control trailing. */
  const rowField = (field: PluginFormField) => {
    const label = contributionText(field.label);
    const error = errors[field.id];
    if (field.kind === "toggle") {
      return {
        ...rowHelp(field.description, error),
        control: (
          <Toggle
            aria-label={label}
            checked={values[field.id] === true}
            onChange={(checked) => updateValue(field.id, checked)}
          />
        ),
      };
    }
    if (field.kind === "number") {
      return {
        ...rowHelp(field.helperText, error),
        control: (
          <TextField
            label={label}
            hideLabel
            variant="row"
            type="number"
            min={field.min}
            max={field.max}
            step={field.step}
            aria-invalid={error ? true : undefined}
            className="w-20"
            value={String(values[field.id] ?? 0)}
            onChange={(event) => updateValue(field.id, Number(event.target.value))}
            onBlur={reactive ? flush : undefined}
          />
        ),
      };
    }
    if (field.kind === "time") {
      return {
        ...rowHelp(field.helperText, error),
        control: (
          <TimeField
            label={label}
            hideLabel
            variant="row"
            minuteStep={field.minuteStep}
            hoursLabel={t("viewer.hours")}
            minutesLabel={t("viewer.minutes")}
            value={String(values[field.id] ?? "")}
            onChange={(value) => {
              updateValue(field.id, value);
              if (reactive) flush();
            }}
          />
        ),
      };
    }
    if (field.kind === "select") {
      return {
        ...rowHelp(field.helperText, error),
        control: (
          <Select
            ariaLabel={label}
            variant="row"
            className="max-w-full"
            options={field.options.map((option) => ({
              value: option.value,
              label: contributionText(option.label),
            }))}
            value={String(values[field.id] ?? "")}
            onChange={(value) => updateValue(field.id, value)}
          />
        ),
      };
    }
    return null;
  };

  /** Free text, credentials and composite pickers: full width under the label. */
  const stackedField = (field: PluginFormField) => {
    if (field.kind === "text") {
      return (
        <PluginTextControl
          label={contributionText(field.label)}
          type={field.inputMode ?? "text"}
          placeholder={field.placeholder && contributionText(field.placeholder)}
          helper={field.helperText && contributionText(field.helperText)}
          error={errors[field.id]}
          maxLength={field.maxLength}
          value={String(values[field.id] ?? "")}
          onChange={(event) => updateValue(field.id, event.target.value)}
          onBlur={reactive ? flush : undefined}
        />
      );
    }
    if (field.kind === "textarea") {
      return (
        <TextArea
          label={contributionText(field.label)}
          placeholder={field.placeholder && contributionText(field.placeholder)}
          helperText={field.helperText && contributionText(field.helperText)}
          rows={field.rows ?? 4}
          maxLength={field.maxLength}
          error={errors[field.id]}
          value={String(values[field.id] ?? "")}
          onChange={(event) => updateValue(field.id, event.target.value)}
          onBlur={reactive ? flush : undefined}
        />
      );
    }
    if (field.kind === "date") {
      return (
        <DateField
          label={contributionText(field.label)}
          helperText={field.helperText && contributionText(field.helperText)}
          error={errors[field.id]}
          locale={locale}
          min={field.min}
          max={field.max}
          value={String(values[field.id] ?? "")}
          onChange={(value) => {
            updateValue(field.id, value);
            if (reactive) flush();
          }}
        />
      );
    }
    if (field.kind === "multiChoice") {
      const selected = values[field.id];
      return (
        <CheckboxGroup
          label={contributionText(field.label)}
          helperText={field.helperText && contributionText(field.helperText)}
          error={errors[field.id]}
          options={field.options.map((option) => ({
            value: option.value,
            label: contributionText(option.label),
          }))}
          value={Array.isArray(selected) ? selected : []}
          onChange={(value) => updateValue(field.id, value)}
        />
      );
    }
    if (field.kind === "secret") {
      return (
        <PluginSecretField
          field={field}
          adapter={view.secrets}
          error={errors[field.id]}
          onChanged={() => setSecretsRevision((current) => current + 1)}
        />
      );
    }
    if (field.kind === "select") {
      return (
        <PluginDynamicSelectField
          field={field}
          value={String(values[field.id] ?? "")}
          values={values}
          resolve={view.resolveOptions}
          revision={secretsRevision}
          error={errors[field.id]}
          onChange={(value) => updateValue(field.id, value)}
          onBlur={reactive ? flush : undefined}
        />
      );
    }
    if (field.kind === "choice") {
      return (
        <ChoiceGroup
          layout={plated ? "row" : "inline"}
          label={contributionText(field.label)}
          error={errors[field.id]}
          options={field.options.map((option) => ({
            value: option.value,
            label: contributionText(option.label),
            icon: option.icon ? renderPluginIcon(option.icon, 15) : undefined,
          }))}
          value={String(values[field.id] ?? "")}
          onChange={(value) => updateValue(field.id, value)}
        />
      );
    }
    if (field.kind === "checkbox") {
      return (
        <Checkbox
          label={contributionText(field.label)}
          description={field.description && contributionText(field.description)}
          error={errors[field.id]}
          checked={values[field.id] === true}
          onChange={(event) => updateValue(field.id, event.target.checked)}
        />
      );
    }
    return null;
  };

  return (
    // The host checks what the fields declare and says so in the app's words;
    // the browser's own check would hold the form back before it is asked.
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      {/* A fieldset disables every native control inside it — inputs, the
          shared selects' and toggles' buttons, secret fields — while locked. */}
      <fieldset disabled={locked} aria-busy={locked || undefined} className="m-0 flex min-w-0 flex-col border-0 p-0">
        {visibleFields.map((field) => {
          if (pluginFormFieldLayout(field) === "row") {
            const row = rowField(field);
            if (!row) return null;
            return <SettingsRow key={field.id} title={contributionText(field.label)} {...row} />;
          }
          if (plated)
            return ROW_KINDS.has(field.kind) ? (
              <Fragment key={field.id}>{stackedField(field)}</Fragment>
            ) : (
              <Plate.Block key={field.id}>{stackedField(field)}</Plate.Block>
            );
          return (
            <div key={field.id} className="py-3 first:pt-0 last:pb-0">
              {stackedField(field)}
            </div>
          );
        })}
        {!reactive && (
          <div className={cn("flex justify-end", plated ? "py-2" : "pt-3")}>
            <Button type="submit" size={plated ? "xs" : "sm"} disabled={busy}>
              {view.submitLabel ?? t("viewer.submit")}
            </Button>
          </div>
        )}
      </fieldset>
    </form>
  );
}
