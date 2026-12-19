/**
 * One clock for the wheel gesture machines (see wheel-gesture.ts), anchored to
 * the main window's `performance.now()`.
 *
 * `event.timeStamp` is relative to each document's own time origin — a
 * section iframe's clock starts near zero when the section loads, while the
 * reader root's counts from app launch — so a gesture whose events straddle
 * the two listener surfaces (or a section swap mid-momentum) would jump the
 * raw clock by minutes, which the machine reads as a quiet gap: it unlatches
 * against the swipe's leftover momentum and fires a second, phantom turn.
 *
 * Every timestamp is translated with a min-tracked offset per listener
 * surface instead of stamping arrival time directly: within one document the
 * hardware spacing is preserved (a delivery stall can only overestimate an
 * offset candidate, never shrink the tracked minimum), and across documents
 * the origins line up on one axis.
 */
export type WheelClockEvent = Pick<Event, "currentTarget" | "timeStamp">;

export type WheelClock = (event: WheelClockEvent) => number;

export function createWheelClock(now: () => number = () => performance.now()): WheelClock {
  const offsets = new WeakMap<EventTarget, number>();
  return (event) => {
    const target = event.currentTarget;
    const arrival = now();
    if (!target) return arrival;
    const candidate = arrival - event.timeStamp;
    const known = offsets.get(target);
    const offset = known == null ? candidate : Math.min(known, candidate);
    offsets.set(target, offset);
    return event.timeStamp + offset;
  };
}
