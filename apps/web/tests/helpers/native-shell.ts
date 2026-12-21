/**
 * The native shell, as a test stands it up: Tauri's own IPC mock
 * (`@tauri-apps/api/mocks`) answering the commands the test names. It sits
 * below the app's IPC seam (`platform/ipc`), so everything above it runs as in
 * the desktop app: `isTauri()` is true, a failure arrives as the Rust side
 * sends it (`{ code, message }`) and is normalized by the real seam, and
 * native events reach the app's own `listen` subscriptions.
 *
 * It answers nothing by itself. A command the test did not answer rejects
 * (`test/unanswered`) and is remembered, and `restore()` fails the test with
 * the list: native traffic a flow causes is part of what the test states.
 * It is not a second store: the answers are the test's fixtures, not a model
 * of `crates/store`, whose behaviour its own Rust tests and the desktop e2e
 * suites cover.
 */
import type { InvokeArgs } from "@tauri-apps/api/core";
import { emit as emitEvent } from "@tauri-apps/api/event";
import { mockIPC } from "@tauri-apps/api/mocks";

/**
 * One call the app made, with the arguments it passed and the headers it sent
 * along (a raw-bytes command such as `library_provide_cover` names what the
 * bytes are for in them).
 */
export type NativeCall = { command: string; args: InvokeArgs | undefined; headers?: Record<string, string> };

export type NativeShell = {
  /**
   * What `command` returns from now on: a value, or a function of the call's
   * arguments (async allowed; a throw rejects the call).
   */
  answer(command: string, answer: unknown): NativeShell;
  /** `command` fails from now on as a Rust command does, which the app's seam turns into an `IpcError`. */
  fail(command: string, code: string, message?: string): NativeShell;
  /**
   * Drops the test's answer for `command`: a command goes back to unanswered,
   * one of Tauri's event plugin (`plugin:event|listen`) back to the shell's
   * own event bus.
   */
  forget(command: string): NativeShell;
  /** Every call so far, in order (Tauri's plugins for events and logs aside). */
  readonly calls: readonly NativeCall[];
  /** What the app wrote to the native log (`platform/logger`), in order. */
  readonly logs: readonly NativeLog[];
  /** The arguments of each call to `command` so far, in order. */
  callsTo(command: string): InvokeArgs[];
  /** A native event, delivered to the app's listeners as Rust's `emit` would. */
  emit(event: string, payload?: unknown): Promise<void>;
  /** How many of the app's listeners on `event` are live: registered and not yet unlistened. */
  listeners(event: string): number;
  /** Removes the shell; throws if the app called a command the test never answered. */
  restore(): void;
};

type TauriInvoke = (command: string, args?: InvokeArgs, options?: unknown) => Promise<unknown>;

/** One line the app logged; `level` is the log plugin's (1 trace … 5 error). */
export type NativeLog = { level: number; message: string };

/** What the shell rejects an unanswered command with. */
export const UNANSWERED = "test/unanswered";

/**
 * Tauri's own plugins the shell serves itself: events (`listen`, `emit`,
 * through the mock) and the log (`plugin:log|log`, kept in `logs`).
 */
const isPlatformPlugin = (command: string) => command.startsWith("plugin:event|") || command === LOG;
const LOG = "plugin:log|log";

/**
 * Installs the shell on the test's window (one installed with jsdom), or, for
 * a test without a DOM, on a bare window holding only the native bridge.
 */
export function installNativeShell(): NativeShell {
  const bare = typeof window === "undefined";
  if (bare) {
    // What app code reaches through `window.` outside a document: the
    // randomness Tauri's mock draws callback ids from and the timers.
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      writable: true,
      value: {
        crypto: globalThis.crypto,
        setTimeout: globalThis.setTimeout,
        clearTimeout: globalThis.clearTimeout,
        setInterval: globalThis.setInterval,
        clearInterval: globalThis.clearInterval,
      },
    });
  }
  // The window it is installed on, kept for restore(): a DOM test may have
  // put its window away by then.
  const host = window;
  const answers = new Map<string, (args: InvokeArgs | undefined) => Promise<unknown>>();
  const calls: NativeCall[] = [];
  const unanswered: string[] = [];
  const logs: NativeLog[] = [];
  // Tauri's mock hands its callback no options; the invoke below sets the
  // headers of the call it passes on, which the mock reaches synchronously.
  let headers: Record<string, string> | undefined;

  mockIPC(
    (command, args) => {
      calls.push(headers ? { command, args, headers } : { command, args });
      headers = undefined;
      if (command === LOG) {
        const { level, message } = args as { level: number; message: string };
        logs.push({ level, message });
        return null;
      }
      const answer = answers.get(command);
      if (answer) return answer(args);
      unanswered.push(command);
      return Promise.reject({ code: UNANSWERED, message: `the test gave no answer for ${command}` });
    },
    { shouldMockEvents: true },
  );
  // The event plugin is served by the mock's own bus, ahead of the callback
  // above. A test that answers one of its commands (a listener the shell
  // refuses) is served that answer instead.
  const internals = (window as unknown as { __TAURI_INTERNALS__: { invoke: TauriInvoke } }).__TAURI_INTERNALS__;
  const bus = internals.invoke;
  // Live listeners by event, as the bus registers and drops them (the id
  // `listen` resolves to is the one `unlisten` names).
  const live = new Map<string, Set<number>>();
  internals.invoke = (command, args, options) => {
    const answer = command.startsWith("plugin:event|") ? answers.get(command) : undefined;
    if (answer) return answer(args);
    if (command === "plugin:event|listen") {
      const { event, handler } = args as { event: string; handler: number };
      live.set(event, (live.get(event) ?? new Set()).add(handler));
    } else if (command === "plugin:event|unlisten") {
      const { event, eventId } = args as { event: string; eventId: number };
      live.get(event)?.delete(eventId);
      // The mock's bus looks the listener up as `id`, which Tauri's `unlisten`
      // does not send: without it the bus would keep calling a dropped listener.
      return bus(command, { event, eventId, id: eventId }, options);
    }
    const sent = (options as { headers?: HeadersInit } | undefined)?.headers;
    headers = sent ? Object.fromEntries(new Headers(sent)) : undefined;
    return bus(command, args, options);
  };

  const shell: NativeShell = {
    answer(command, answer) {
      answers.set(command, async (args) => (typeof answer === "function" ? answer(args ?? {}) : answer));
      return shell;
    },
    fail(command, code, message = code) {
      answers.set(command, () => Promise.reject({ code, message }));
      return shell;
    },
    forget(command) {
      answers.delete(command);
      return shell;
    },
    get calls() {
      return calls.filter((call) => !isPlatformPlugin(call.command));
    },
    logs,
    callsTo(command) {
      return calls.filter((call) => call.command === command).map((call) => call.args ?? {});
    },
    emit: (event, payload) => emitEvent(event, payload),
    listeners: (event) => live.get(event)?.size ?? 0,
    restore() {
      // clearMocks() works on the global window, which a DOM test may have
      // removed already; the bridge is taken off the window it was put on.
      if (bare) Reflect.deleteProperty(globalThis, "window");
      else {
        Reflect.deleteProperty(host, "__TAURI_INTERNALS__");
        Reflect.deleteProperty(host, "__TAURI_EVENT_PLUGIN_INTERNALS__");
      }
      if (unanswered.length > 0)
        throw new Error(
          `The app called native commands the test did not answer: ${[...new Set(unanswered)].join(", ")}`,
        );
    },
  };
  return shell;
}
