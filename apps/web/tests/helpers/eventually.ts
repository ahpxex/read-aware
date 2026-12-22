/**
 * Waits, inside `act()`, until `check` stops throwing: for what a flow does
 * after the screen settles and that no query can find, such as the native
 * calls a background save makes. What the reader can see is waited for with
 * Testing Library's `findBy…` queries instead.
 */
import { act } from "react";
import { PATIENCE_MS } from "@read-aware/ui/testing";

export async function eventually<T>(check: () => T, { timeout = PATIENCE_MS, interval = 10 } = {}): Promise<T> {
  const deadline = Date.now() + timeout;
  while (true) {
    try {
      return check();
    } catch (error) {
      if (Date.now() >= deadline) throw error;
    }
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, interval)));
  }
}
