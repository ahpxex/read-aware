import { useEffect, useState, type CSSProperties } from "react";
import { Snowflake } from "@phosphor-icons/react";
import { cn } from "./lib/cn";

type SnowfallProps = {
  /** How many times it has been asked to snow: each rise starts one snowfall, zero none. */
  falls: number;
  /** Where it snows: the nearest positioned box, or the window with `fixed`. */
  className?: string;
};

const FLAKES = 26;

/** The same flakes in every snowfall: spread by the golden ratio, so no two neighbours fall alike. */
const flakes = Array.from({ length: FLAKES }, (_, index) => {
  const spread = (step: number) => (index * step) % 1;
  return {
    left: `${2 + spread(0.618) * 95}%`,
    size: 8 + Math.round(spread(0.383) * 8),
    time: 5 + spread(0.271) * 4,
    delay: spread(0.734) * 3.5,
    drift: (spread(0.457) - 0.5) * 48,
  };
});

const LAST_S = Math.max(...flakes.map(({ time, delay }) => time + delay));

/**
 * A few flakes that fall once over a surface and are gone: the small holiday
 * touch of a release, never standing decoration. It takes no press and says
 * nothing to a screen reader, and where motion is reduced (e-ink included) it
 * does not snow at all.
 */
export function Snowfall({ falls, className }: SnowfallProps) {
  const [over, setOver] = useState(0);
  useEffect(() => {
    if (falls === 0) return;
    const timer = setTimeout(() => setOver(falls), LAST_S * 1000);
    return () => clearTimeout(timer);
  }, [falls]);
  if (falls === over) return null;
  return (
    <div
      key={falls}
      aria-hidden="true"
      data-snowfall=""
      className={cn(
        "pointer-events-none absolute inset-0 z-10 overflow-hidden text-fg-subtle/60 motion-reduce:hidden",
        className,
      )}
    >
      {flakes.map(({ left, size, time, delay, drift }, index) => (
        <div
          key={index}
          className="animate-snowfall absolute inset-y-0"
          style={
            {
              left,
              "--ra-snow-time": `${time}s`,
              "--ra-snow-delay": `${delay}s`,
              "--ra-snow-drift": `${drift}px`,
            } as CSSProperties
          }
        >
          <Snowflake size={size} weight="light" />
        </div>
      ))}
    </div>
  );
}
