/**
 * Lets a test page act as a user: the page asks for mouse, touch, wheel and key
 * input (`tests/runtime/reader-view/input.ts`), and Chrome itself produces it, so
 * hit testing, text selection, focus and the events a gesture synthesizes are the
 * browser's own, not a script's idea of them. It can also ask for a garbage
 * collection, to see what is still held afterwards.
 */
import type { DevTools } from "./headless-chrome";

/** The page calls this global with an `InputRequest` as JSON. */
export const INPUT_BINDING = "__chromeInput";

export type InputCommand = {
  method:
    | "Input.dispatchMouseEvent"
    | "Input.dispatchTouchEvent"
    | "Input.dispatchKeyEvent"
    | "Input.insertText"
    | "HeapProfiler.collectGarbage";
  params: Record<string, unknown>;
  /** How long to wait after it, for gestures that are a matter of time (a hold). */
  waitMs?: number;
};

export type InputRequest = { id: number; commands: InputCommand[] };

const ALLOWED = new Set<string>([
  "Input.dispatchMouseEvent",
  "Input.dispatchTouchEvent",
  "Input.dispatchKeyEvent",
  "Input.insertText",
  "HeapProfiler.collectGarbage",
] satisfies InputCommand["method"][]);

/** Answers the page's input requests, in order, until the connection closes. */
export async function serveChromeInput(devtools: DevTools, sessionId: string): Promise<void> {
  let queue: Promise<void> = Promise.resolve();
  devtools.on((event) => {
    if (event.sessionId !== sessionId || event.method !== "Runtime.bindingCalled") return;
    const call = event.params as { name: string; payload: string; executionContextId: number };
    if (call.name !== INPUT_BINDING) return;
    queue = queue.then(async () => {
      const request = JSON.parse(call.payload) as InputRequest;
      let failure: string | null = null;
      try {
        for (const command of request.commands) {
          if (!ALLOWED.has(command.method)) throw new Error(`Not an input command: ${command.method}`);
          await devtools.send(command.method, command.params, sessionId);
          if (command.waitMs) await Bun.sleep(command.waitMs);
        }
      } catch (error) {
        failure = error instanceof Error ? error.message : String(error);
      }
      await devtools
        .send(
          "Runtime.evaluate",
          {
            expression: `window.${INPUT_BINDING}Done?.(${request.id}, ${JSON.stringify(failure)})`,
            contextId: call.executionContextId,
          },
          sessionId,
        )
        .catch(() => {
          // The page that asked is gone; nobody is waiting for the answer.
        });
    });
  });
  await devtools.send("Runtime.enable", {}, sessionId);
  await devtools.send("Runtime.addBinding", { name: INPUT_BINDING }, sessionId);
}
