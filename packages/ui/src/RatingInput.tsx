import { type KeyboardEvent, type MouseEvent } from "react";
import { Star, StarHalf } from "@phosphor-icons/react";
import { useTranslation } from "react-i18next";
import { cn } from "./lib/cn";

type RatingInputProps = {
  /** Accessible name, e.g. "Your rating". */
  label: string;
  /** 0.5 to 5 in half stars; null = unrated. */
  value: number | null;
  /** Omitted: the stars only display the value. */
  onChange?: (value: number | null) => void;
  disabled?: boolean;
  size?: number;
  className?: string;
};

const STARS = [1, 2, 3, 4, 5] as const;

/**
 * Five stars in half-star steps. As an input it is one slider: arrows move
 * by half a star, Home/End go to the ends, Delete clears; clicking the left
 * half of a star sets its half, clicking the current value clears it.
 */
export function RatingInput({ label, value, onChange, disabled = false, size = 18, className }: RatingInputProps) {
  const { t } = useTranslation("ui");
  const current = value ?? 0;
  const text = value === null ? t("ratingNone") : t("ratingValue", { count: value });

  const stars = STARS.map((star) => {
    const Icon = current >= star ? Star : current >= star - 0.5 ? StarHalf : Star;
    const filled = current >= star - 0.5;
    return (
      <Icon
        key={star}
        size={size}
        weight={filled ? "fill" : "regular"}
        aria-hidden="true"
        data-star={star}
        className={cn("shrink-0", filled ? "text-fg" : "text-fg-subtle")}
      />
    );
  });

  if (!onChange) {
    return (
      <span role="img" aria-label={`${label}: ${text}`} className={cn("inline-flex items-center gap-0.5", className)}>
        {stars}
      </span>
    );
  }

  const set = (next: number) => {
    const clamped = Math.min(5, Math.max(0, Math.round(next * 2) / 2));
    onChange(clamped === 0 ? null : clamped);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    const step: Record<string, number | undefined> = {
      ArrowRight: 0.5,
      ArrowUp: 0.5,
      ArrowLeft: -0.5,
      ArrowDown: -0.5,
    };
    if (step[event.key] !== undefined) set(current + step[event.key]!);
    else if (event.key === "Home" || event.key === "Delete" || event.key === "Backspace") onChange(null);
    else if (event.key === "End") set(5);
    else return;
    event.preventDefault();
  };

  const onClick = (event: MouseEvent<HTMLDivElement>) => {
    if (disabled) return;
    const target = (event.target as Element).closest("[data-star]");
    if (!target) return;
    const star = Number(target.getAttribute("data-star"));
    const box = target.getBoundingClientRect();
    const next = event.clientX < box.left + box.width / 2 ? star - 0.5 : star;
    set(next === value ? 0 : next);
  };

  return (
    // A slider is the one ARIA role with half steps; the stars are its track.
    <div
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={5}
      aria-valuenow={current}
      aria-valuetext={text}
      aria-disabled={disabled || undefined}
      onKeyDown={onKeyDown}
      onClick={onClick}
      className={cn(
        "inline-flex cursor-pointer items-center gap-0.5 rounded-mark outline-none focus-visible:ring-1 focus-visible:ring-fg",
        disabled && "cursor-default opacity-50",
        className,
      )}
    >
      {stars}
    </div>
  );
}
