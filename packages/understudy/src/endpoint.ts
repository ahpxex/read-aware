/** HTTP client of the Understudy endpoint (crates/tauri-plugin-understudy). */
import type { SessionInfo } from "./session";

export class UnderstudyError extends Error {
  constructor(
    /** `understudy/*` from the endpoint, or a driver code such as `timeout` or `strict`. */
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "UnderstudyError";
  }
}

export interface WindowGeometry {
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
  scaleFactor: number;
  visible: boolean;
  focused: boolean;
}

export class Endpoint {
  readonly #base: string;
  readonly #headers: Record<string, string>;
  /** Why this endpoint no longer leads to the app, once its instance ended. */
  #retired: string | undefined;

  constructor(readonly session: SessionInfo) {
    this.#base = `http://127.0.0.1:${session.port}`;
    this.#headers = { authorization: `Bearer ${session.token}`, "content-type": "application/json" };
  }

  /** Makes later requests fail with `reason` instead of a connection error. */
  retire(reason: string): void {
    this.#retired = reason;
  }

  async #request(path: string, body?: unknown): Promise<Response> {
    if (this.#retired !== undefined) throw new UnderstudyError("understudy/retired", this.#retired);
    let response: Response;
    try {
      response = await fetch(this.#base + path, {
        method: body === undefined ? "GET" : "POST",
        headers: this.#headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (error) {
      throw new UnderstudyError(
        "understudy/disconnected",
        `The app (pid ${this.session.pid}) is not answering on port ${this.session.port}: ${String(error)}`,
      );
    }
    if (!response.ok) {
      // A failure without a JSON body still reports its status below.
      const payload = (await response.json().catch(() => null)) as { error?: { code: string; message: string } } | null;
      throw new UnderstudyError(
        payload?.error?.code ?? "understudy/http",
        payload?.error?.message ?? `HTTP ${response.status} from ${path}`,
      );
    }
    return response;
  }

  async evaluate(expression: string, options: { timeoutMs?: number; window?: string } = {}): Promise<unknown> {
    const response = await this.#request("/v1/eval", { expression, ...options });
    return ((await response.json()) as { value: unknown }).value;
  }

  async screenshot(options: { format?: "png" | "jpeg"; window?: string } = {}): Promise<Uint8Array> {
    const response = await this.#request("/v1/screenshot", options);
    return new Uint8Array(await response.arrayBuffer());
  }

  async window(options: { window?: string; size?: { width: number; height: number } } = {}): Promise<WindowGeometry> {
    const response = await this.#request("/v1/window", options);
    return (await response.json()) as WindowGeometry;
  }

  async info(): Promise<{ identifier: string; pid: number; isolated: boolean; windows: string[] }> {
    const response = await this.#request("/v1/session");
    return (await response.json()) as { identifier: string; pid: number; isolated: boolean; windows: string[] };
  }

  async quit(): Promise<void> {
    await this.#request("/v1/quit", {});
  }
}
