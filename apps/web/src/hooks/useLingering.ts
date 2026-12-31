import { useEffect, useState } from "react";

/** `value`, or for `ms` after it became null what it was: something on its way out keeps its content. */
export function useLingering<T>(value: T | null, ms: number): T | null {
  const [last, setLast] = useState(value);
  if (value !== null && value !== last) setLast(value);
  useEffect(() => {
    if (value !== null || last === null) return;
    const timer = setTimeout(() => setLast(null), ms);
    return () => clearTimeout(timer);
  }, [value, last, ms]);
  return value ?? last;
}
