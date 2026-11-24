import { useId, useState, type KeyboardEvent } from "react";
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
  className,
}: TagInputProps) {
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
      <label htmlFor={id} className="font-sans text-[13px] font-medium text-fg-muted">
        {label}
      </label>
      <div className="flex flex-wrap items-center gap-1.5 border-b border-border pb-2 focus-within:border-fg">
        {values.map((value) => (
          <Tag key={value} onRemove={disabled ? undefined : () => onChange(values.filter((other) => other !== value))}>
            {value}
          </Tag>
        ))}
        <input
          id={id}
          list={`${id}-suggestions`}
          value={draft}
          disabled={disabled}
          placeholder={values.length ? undefined : placeholder}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={onKeyDown}
          onBlur={() => add(draft)}
          className="min-w-24 flex-1 bg-transparent font-sans text-sm text-fg outline-none placeholder:text-fg-subtle"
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
