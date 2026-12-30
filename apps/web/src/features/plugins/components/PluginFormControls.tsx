/**
 * The controls a plugin's form shares with the app's settings: under their
 * label with the help below in a dialog, and one row of a plate on the
 * plugin's settings page, the help behind the row's mark.
 */
import type { ComponentProps } from "react";
import { Select, SettingsRow, TextField, TextFieldRow } from "@read-aware/ui";
import { usePluginFieldRows } from "../hooks/usePluginSurface";

type TextControlProps = Omit<ComponentProps<typeof TextField>, "helperText" | "variant" | "hideLabel" | "ref"> & {
  helper?: string;
  /** Classes of the field under its label; a row sets its own width. */
  className?: string;
};

export function PluginTextControl({ helper, className, ...field }: TextControlProps) {
  const rows = usePluginFieldRows();
  return rows ? (
    <TextFieldRow {...field} hint={helper} />
  ) : (
    <TextField {...field} helperText={helper} className={className} />
  );
}

type SelectControlProps = Omit<ComponentProps<typeof Select>, "helperText" | "variant" | "ariaLabel" | "label"> & {
  label: string;
  helper?: string;
};

export function PluginSelectControl({ label, helper, error, ...select }: SelectControlProps) {
  const rows = usePluginFieldRows();
  return rows ? (
    <SettingsRow
      title={label}
      hint={helper}
      description={error && <span className="text-danger">{error}</span>}
      control={<Select {...select} variant="row" ariaLabel={label} />}
    />
  ) : (
    <Select {...select} label={label} helperText={helper} error={error} />
  );
}
