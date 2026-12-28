import { SettingsRow, Stepper } from "@read-aware/ui";

type OptionStepperRowProps<T extends string> = {
  label: string;
  value: T;
  /** The choices in order, from the least to the most. */
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
  decrementLabel: string;
  incrementLabel: string;
  /** Drop the hairline above, for the first row of a list. */
  borderless?: boolean;
};

/**
 * One line of a settings list for an ordered choice with more steps than a
 * line holds (text size, font weight): the label leads, and the current step
 * stands between a minus and a plus at the trailing edge. A choice of a few
 * words is a `ChoiceGroup` with `layout="row"`.
 */
export function OptionStepperRow<T extends string>({
  label,
  value,
  options,
  onChange,
  decrementLabel,
  incrementLabel,
  borderless,
}: OptionStepperRowProps<T>) {
  const index = Math.max(
    0,
    options.findIndex((option) => option.value === value),
  );
  const step = (by: number) => {
    const next = options[index + by];
    if (next) onChange(next.value);
  };
  return (
    <SettingsRow
      borderless={borderless}
      className="gap-x-4 py-1"
      title={label}
      control={
        <Stepper
          // The plus itself, not its wider button, ends where the other rows' controls do.
          className="-mr-4 min-w-44"
          label={label}
          valueText={options[index]?.label ?? ""}
          canDecrement={index > 0}
          canIncrement={index < options.length - 1}
          onDecrement={() => step(-1)}
          onIncrement={() => step(1)}
          decrementLabel={decrementLabel}
          incrementLabel={incrementLabel}
        />
      }
    />
  );
}
