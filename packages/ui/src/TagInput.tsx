import { useId, useState, type KeyboardEvent } from "react";
import { Plus } from "@phosphor-icons/react";
import { Tag } from "./Tag";
import { cn } from "./lib/cn";

type TagInputProps = {
  label: string;
  values: readonly string[];
  /** Called with the full new list; the caller decides what a tag may be. */
  onChange: (values: string[]) => void;
  /** Existing tags offered while typing. */
  suggestions?: readonly string[];
  placeholder?: string;
  disabled?: boolean;
  /**
   * `field` (default): a labelled field with an underline, for forms.
   * `inline`: the chips alone and a quiet "+ placeholder" after them, for
   * sitting among other details; the label is for assistive technology only.
   */
  variant?: "field" | "inline";
  className?: string;
};

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Tags as removable chips and a field that adds one on Enter or a comma.
 * Backspace in the empty field removes the last tag. Suggestions are the
 * platform's own list for the field, so they keep native keyboard behavior.
 */
export function TagInput({
  label,
  values,
  onChange,
  suggestions = [],
  placeholder,
  disabled = false,
  variant = "field",
  className,
}: TagInputProps) {
  const inline = variant === "inline";
  const id = useId();
  const [draft, setDraft] = useState("");

  const add = (raw: string) => {
    const name = raw.trim().split(/\s+/).join(" ");
    setDraft("");
    if (!name || values.some((value) => same(value, name))) return;
    // A suggestion keeps its existing spelling.
    onChange([...values, suggestions.find((suggestion) => same(suggestion, name)) ?? name]);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter" || event.key === "," || event.key === "，") {
      event.preventDefault();
      add(draft);
    } else if (event.key === "Backspace" && !draft && values.length) {
      onChange(values.slice(0, -1));
    }
  };

  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <label htmlFor={id} className={cn("font-sans text-[13px] font-medium text-fg-muted", inline && "sr-only")}>
        {label}
      </label>
      <div
        className={cn(
          "flex flex-wrap items-center gap-1.5",
          // Room for a finger on a chip's button, above the field.
          "pointer-coarse:gap-y-3",
          !inline && "border-b border-border pb-2 focus-within:border-fg",
        )}
      >
        {values.map((value) => (
          <Tag
            key={value}
            // Inline, the chips are among the words of the page: an outline is quieter than a fill.
            variant={inline ? "outline" : "default"}
            onRemove={disabled ? undefined : () => onChange(values.filter((other) => other !== value))}
          >
            {value}
          </Tag>
        ))}
        {inline && !disabled && (
          <Plus size={12} weight="bold" aria-hidden="true" className="-mr-1 shrink-0 text-fg-subtle" />
        )}
        <input
          id={id}
          list={`${id}-suggestions`}
          value={draft}
          disabled={disabled}
          // Inline, the placeholder is the only sign the field is there.
          placeholder={inline || !values.length ? placeholder : undefined}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={onKeyDown}
          onBlur={() => add(draft)}
          className={cn(
            "min-w-24 flex-1 bg-transparent font-sans text-fg outline-none placeholder:text-fg-subtle",
            inline ? "text-caption placeholder:transition-colors hover:placeholder:text-fg-muted" : "text-sm",
          )}
        />
        <datalist id={`${id}-suggestions`}>
          {suggestions
            .filter((suggestion) => !values.some((value) => same(value, suggestion)))
            .map((suggestion) => (
              <option key={suggestion} value={suggestion} />
            ))}
        </datalist>
      </div>
    </div>
  );
}
