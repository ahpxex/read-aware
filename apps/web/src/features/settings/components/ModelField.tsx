/**
 * The model of one AI provider, as a row of a settings plate: a searchable
 * catalog picker where the provider lists its models, the subscription's fixed
 * choices, or a free-text id for a custom endpoint. Settings → AI and plugin
 * model choices share it.
 */
import type { ReactNode } from "react";
import { Select, SettingsRow, TextFieldRow } from "@read-aware/ui";
import { isCatalogProvider, SUBSCRIPTION_MODELS, type AIProvider } from "@/features/ai";
import type { useModelCatalog } from "../hooks/useModelCatalog";
import { ModelPicker } from "./ModelPicker";

type ModelFieldProps = {
  provider: AIProvider;
  /** The provider's catalog, from `useModelCatalog(provider)`. */
  catalog: ReturnType<typeof useModelCatalog>;
  label: string;
  value: string;
  onChange: (value: string) => void;
  /** Free-text ids commit on blur rather than per keystroke. */
  onBlur?: () => void;
  description?: ReactNode;
  hint?: string;
  placeholder?: string;
};

export function ModelField({
  provider,
  catalog,
  label,
  value,
  onChange,
  onBlur,
  description,
  hint,
  placeholder,
}: ModelFieldProps) {
  const row = { description, hint };
  if (isCatalogProvider(provider))
    return (
      <SettingsRow
        title={label}
        {...row}
        control={
          <ModelPicker label={label} value={value} onChange={onChange} catalog={catalog} placeholder={placeholder} />
        }
      />
    );
  if (provider === "readaware") {
    // A saved id the subscription no longer lists stays visible as itself.
    const options =
      !value || SUBSCRIPTION_MODELS.some((option) => option.value === value)
        ? SUBSCRIPTION_MODELS
        : [{ label: value, value }, ...SUBSCRIPTION_MODELS];
    return (
      <SettingsRow
        title={label}
        {...row}
        control={<Select variant="row" ariaLabel={label} value={value} onChange={onChange} options={options} />}
      />
    );
  }
  return (
    <TextFieldRow
      label={label}
      {...row}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      onBlur={onBlur}
      placeholder={placeholder}
    />
  );
}
