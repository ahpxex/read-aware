/**
 * The app's own functions an isolated Understudy instance (the desktop e2e
 * tests) calls to do in one step what no click does: commit a long history of
 * changes, or write a setting the way background work does. `main.tsx` puts
 * them on `window.__readawareTestSeams`, only on a page Understudy runs as an
 * isolated instance, so no other launch has them. The tests' side of this
 * contract is `apps/desktop/e2e/seams.ts`.
 */
import { commitDomainEvents } from "./domain-events";
import { localKV } from "./local-store";

const testSeams = { commitDomainEvents, localKV };

export type TestSeams = typeof testSeams;

export function publishTestSeams(): void {
  Object.defineProperty(globalThis, "__readawareTestSeams", { value: testSeams, configurable: true });
}
