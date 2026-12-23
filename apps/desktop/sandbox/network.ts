/** What `sandbox net` can do to a lane, read from the command line's words. */
import type { Fault, ProxyLane, RequestMatch } from "../e2e/fault-proxy";

export interface NetworkOptions {
  /** How many requests meet the fault; one unless given, every one with `always`. */
  times?: number;
  always?: boolean;
  method?: string;
  /** A regular expression over the path with its query. */
  path?: string;
  /** Seconds for a status' Retry-After. */
  retryAfter?: number;
  /** Fixes the draws of `chaos`. */
  seed?: number;
}

export type NetworkAction =
  | { kind: "offline"; offline: boolean }
  | { kind: "clear" }
  | { kind: "log" }
  | { kind: "chaos"; rate: number }
  | { kind: "fault"; fault: Fault };

/** The faults `chaos` draws from. */
const CHAOS_FAULTS: Fault[] = [
  { kind: "reset" },
  { kind: "lose-response" },
  { kind: "truncate" },
  { kind: "delay", ms: 1_500 },
  { kind: "status", status: 503 },
];

export const NETWORK_USAGE =
  "offline | online | status <code> | delay <ms> | reset | lose-response | truncate | chaos <rate 0-1> | clear | log";

export function parseNetworkAction(words: string[]): NetworkAction {
  const [verb, value] = words;
  const number = (what: string, min: number, max: number) => {
    const parsed = Number(value);
    if (value === undefined || !Number.isFinite(parsed) || parsed < min || parsed > max) {
      throw new Error(`net ${verb} needs ${what}`);
    }
    return parsed;
  };
  switch (verb) {
    case "offline":
    case "online":
      return { kind: "offline", offline: verb === "offline" };
    case "clear":
    case "log":
      return { kind: verb };
    case "chaos":
      return { kind: "chaos", rate: number("a rate from 0 to 1", 0, 1) };
    case "status":
      return { kind: "fault", fault: { kind: "status", status: number("an HTTP status", 400, 599) } };
    case "delay":
      return { kind: "fault", fault: { kind: "delay", ms: number("milliseconds", 1, 600_000) } };
    case "reset":
    case "lose-response":
    case "truncate":
      return { kind: "fault", fault: { kind: verb } };
    default:
      throw new Error(`Expected: net <device|webdav> ${NETWORK_USAGE}`);
  }
}

/** Applies an action to a lane and says what the lane does now, or lists its last requests. */
export function applyNetworkAction(lane: ProxyLane, action: NetworkAction, options: NetworkOptions): string {
  switch (action.kind) {
    case "offline":
      lane.offline = action.offline;
      return action.offline ? `${lane.name} is offline` : `${lane.name} is online`;
    case "clear":
      lane.clear();
      lane.offline = false;
      return `${lane.name} has a clean network`;
    case "chaos":
      lane.chaos(action.rate === 0 ? null : { rate: action.rate, seed: options.seed ?? 1, faults: CHAOS_FAULTS });
      return `${lane.name} loses ${Math.round(action.rate * 100)}% of its requests to random faults`;
    case "log":
      return lane.log
        .slice(-50)
        .map(
          ({ at, method, path, status, fault }) =>
            `${new Date(at).toISOString().slice(11, 23)} ${method} ${path} ${status ?? "no answer"}${fault ? ` (${fault})` : ""}`,
        )
        .join("\n");
    case "fault": {
      const match: RequestMatch = {
        ...(options.method ? { method: options.method.toUpperCase() } : {}),
        ...(options.path ? { path: new RegExp(options.path) } : {}),
      };
      const fault =
        action.fault.kind === "status" && options.retryAfter !== undefined
          ? { ...action.fault, retryAfterSeconds: options.retryAfter }
          : action.fault;
      const times = options.always ? Number.POSITIVE_INFINITY : (options.times ?? 1);
      lane.inject(match, fault, { times });
      const requests = options.always
        ? "every request"
        : times === 1
          ? "the next request"
          : `the next ${times} requests`;
      return `${lane.name}: ${requests}${options.method || options.path ? " that match" : ""} will meet ${fault.kind}`;
    }
  }
}
