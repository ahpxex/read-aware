import { invoke } from "./ipc";
import { isMobileOS, isTauri } from "./environment";
import { createLogger } from "./logger";
import { rememberedRead } from "./remembered-read";
import { queryLocalApi, type LocalApiReads } from "../domain/local-api";

const log = createLogger("local-api");
export type LocalApiStatus = { enabled: boolean; running: boolean; baseUrl: string; errorCode: string | null };
type Request = { id: string; session: string; path: string; query: string };
/**
 * The bridge this document attached, resolving to its teardown. Only an
 * attached bridge is remembered: an attempt that failed anywhere (loading the
 * event API, listening, the shell's attach) is forgotten, so the next caller
 * tries again instead of inheriting a failure that outlived its cause. Unlike
 * `rememberedRead`, it can be stopped, which detaches what it attached.
 */
let attached: Promise<() => void> | undefined;
export const supportsLocalApi = () => isTauri() && !isMobileOS();

/** Registered once after hydration, independent of settings/reader mount state.
 * A fresh document session invalidates requests belonging to a previous reload. */
export function startLocalApiBridge(): Promise<void> {
  if (!supportsLocalApi()) return Promise.resolve();
  if (!attached) {
    const attempt = attachBridge().catch((error: unknown) => {
      if (attached === attempt) attached = undefined;
      throw error;
    });
    attached = attempt;
  }
  return attached.then(() => undefined);
}

/** Detaches the bridge (a module reload, a test's end); the next start attaches a new session. */
export function stopLocalApiBridge(): void {
  const current = attached;
  attached = undefined;
  current?.then(
    (detach) => detach(),
    () => {
      // An attempt that failed detached what it had attached and reported its failure to its caller.
    },
  );
}

async function attachBridge(): Promise<() => void> {
  const { listen } = await import("@tauri-apps/api/event");
  const session = crypto.randomUUID();
  const lifetime = new AbortController();
  const getReads = rememberedRead(async (): Promise<LocalApiReads> => {
    const { createActorDomainView } = await import("../domain/registry");
    const domains = createActorDomainView(
      "agent",
      { library: "read", reading: "read", annotations: "read", memory: "read" },
      lifetime.signal,
    );
    return {
      library: domains.library!.queries,
      reading: domains.reading!.queries,
      annotations: domains.annotations!.queries,
      memory: domains.memory!.queries,
    };
  });
  const unlisten = await listen<Request>("local-api-request", (event) => {
    if (event.payload.session !== session || lifetime.signal.aborted) return;
    const { id, path, query } = event.payload;
    void (async () => {
      const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(29_000)]);
      const reply = await queryLocalApi(
        await getReads(),
        path,
        query,
        (error) => log.warn("Read failed", error),
        signal,
      );
      if (!signal.aborted) await invoke("local_api_complete", { session, id, reply });
    })().catch(async (error) => {
      log.error("Domain bridge failed", error);
      if (!lifetime.signal.aborted) {
        try {
          await invoke("local_api_complete", {
            session,
            id,
            reply: {
              status: 503,
              body: {
                error: {
                  code: "local-api/unavailable",
                  message: "ReadAware could not prepare this read. Retry when ready.",
                },
              },
            },
          });
        } catch (replyError) {
          log.error("Failure reply could not be delivered", replyError);
        }
      }
    });
  });
  const detach = () => {
    lifetime.abort();
    unlisten();
  };
  try {
    await invoke<LocalApiStatus>("local_api_attach", { session });
  } catch (error) {
    detach();
    throw error;
  }
  return detach;
}
export async function readLocalApiStatus(): Promise<LocalApiStatus> {
  await startLocalApiBridge();
  return invoke("local_api_status");
}
export async function setLocalApiEnabled(enabled: boolean): Promise<LocalApiStatus> {
  await startLocalApiBridge();
  return invoke("local_api_set_enabled", { enabled });
}
export const rotateLocalApiToken = () => invoke<LocalApiStatus>("local_api_rotate_token");
export const readLocalApiToken = () => invoke<string>("local_api_token");
if (import.meta.hot) import.meta.hot.dispose(stopLocalApiBridge);
