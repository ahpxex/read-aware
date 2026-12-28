import { AppError, ERR_IPC_UNKNOWN } from "@read-aware/core";

type StandIns = { answer(kind: string, request: unknown): Promise<unknown> };

/**
 * What to ask instead of the operating system in an isolated Understudy
 * instance (the desktop e2e tests), where a native panel, the browser or the
 * Finder must not come in front of the user; `undefined` in every other
 * launch. Understudy defines it on the page's `window` (the global object) in
 * an isolated instance only.
 */
export function standIns(): StandIns | undefined {
  const page = (globalThis as { __understudyStandIns?: StandIns }).__understudyStandIns;
  return page && { answer: (kind, request) => answer(page, kind, request) };
}

async function answer(standIns: StandIns, kind: string, request: unknown): Promise<unknown> {
  try {
    return await standIns.answer(kind, request);
  } catch (raw) {
    // The plugin rejects with `{ code, message }`, as the endpoint's failures.
    const { code, message } = (typeof raw === "object" && raw !== null ? raw : {}) as {
      code?: unknown;
      message?: unknown;
    };
    throw new AppError(
      typeof code === "string" ? code : ERR_IPC_UNKNOWN,
      `${kind} stand-in: ${typeof message === "string" ? message : String(raw)}`,
    );
  }
}
