/**
 * The model control for one AI provider: a searchable catalog picker where the
 * provider lists its models, the subscription's fixed choices, or a free-text
 * id for a custom endpoint. Settings → AI and plugin model choices share it.
 */
import { Select, TextField } from "@read-aware/ui";
import { SUBSCRIPTION_MODELS, type AIProvider } from "../../ai/lib/ai-config";
import { isCatalogProvider } from "../../ai/lib/model-catalog";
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
  helperText?: string;
  placeholder?: string;
};

export function ModelField({
  provider,
  catalog,
  label,
  value,
  onChange,
  onBlur,
  helperText,
  placeholder,
}: ModelFieldProps) {
  if (isCatalogProvider(provider)) {
    return <ModelPicker label={label} value={value} onChange={onChange} catalog={catalog} helperText={helperText} />;
  }
  if (provider === "readaware") {
    // A saved id the subscription no longer lists stays visible as itself.
    const options =
      !value || SUBSCRIPTION_MODELS.some((option) => option.value === value)
        ? SUBSCRIPTION_MODELS
        : [{ label: value, value }, ...SUBSCRIPTION_MODELS];
    return <Select label={label} value={value} onChange={onChange} options={options} helperText={helperText} />;
  }
  return (
    <TextField
      label={label}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      onBlur={onBlur}
      placeholder={placeholder}
      helperText={helperText}
    />
  );
}
