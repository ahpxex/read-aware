import { forwardRef, type ComponentProps, type ReactNode } from "react";
import { cn } from "./lib/cn";
import { SettingsRow } from "./SettingsRow";
import { TextField } from "./TextField";

type TextFieldRowProps = Omit<
  ComponentProps<typeof TextField>,
  "variant" | "hideLabel" | "helperText" | "leadingIcon" | "ref"
> & {
  /** What the reader must know before filling it in, under the label (see `SettingsRow`). */
  description?: ReactNode;
  /** What the value is or where it goes, behind the mark after the label. */
  hint?: string;
};

/**
 * A short value to type, as one row of a settings plate: its label at one end,
 * the field at the other. What is wrong with the value stands under the field.
 */
export const TextFieldRow = forwardRef<HTMLInputElement, TextFieldRowProps>(function TextFieldRow(
  { label, description, hint, className, ...field },
  ref,
) {
  return (
    <SettingsRow
      title={label}
      description={description}
      hint={hint}
      control={
        <TextField
          ref={ref}
          {...field}
          label={label}
          hideLabel
          variant="row"
          className={cn("w-64 max-w-full", className)}
        />
      }
    />
  );
});
