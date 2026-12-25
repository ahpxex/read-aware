/**
 * A local web server for the services plugins reach over the network: feeds,
 * speech synthesis, catalogues. Tests route paths to responses and read back
 * what the app requested; anything unrouted gets a 404 and is recorded too.
 * A plugin that only reaches fixed public origins is sent here with
 * `routeOrigins` (apps/web/src/platform/origin-routes.ts).
 */
import type { App } from "@ahpx/understudy";

export interface WebRequest {
  method: string;
  path: string;
  query: URLSearchParams;
  headers: Headers;
  body: string;
}

type Handler = (request: WebRequest) => Response | Promise<Response>;

export class FakeWeb {
  readonly requests: WebRequest[] = [];
  private readonly routes = new Map<string, Handler>();

  private constructor(private readonly server: ReturnType<typeof Bun.serve>) {}

  static start(): FakeWeb {
    let web: FakeWeb | undefined;
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request) => (web ? web.handle(request) : new Response("Starting", { status: 503 })),
    });
    web = new FakeWeb(server);
    return web;
  }

  /** The absolute URL of `path` on this server. */
  url(path: string): string {
    return `http://127.0.0.1:${this.server.port}${path}`;
  }

  /** Answers `METHOD path` (or any method, for a bare path) with `handler`. */
  route(route: string, handler: Handler | Response | (() => Response)): void {
    this.routes.set(route, typeof handler === "function" ? handler : () => (handler as Response).clone());
  }

  /**
   * Sends the app's requests to these public origins here instead, so a
   * plugin bound to one service (Open Library) meets this server.
   */
  async routeOrigins(app: App, origins: string[]): Promise<void> {
    const local = new URL(this.url("/")).origin;
    await app.evaluate(
      (routes) => {
        (window as unknown as { __readawareOriginRoutes: Record<string, string> }).__readawareOriginRoutes = routes;
      },
      Object.fromEntries(origins.map((origin) => [origin, local])),
    );
  }

  /** The requests made to `path`. */
  requested(path: string): WebRequest[] {
    return this.requests.filter((request) => request.path === path);
  }

  async stop(): Promise<void> {
    await this.server.stop(true);
  }

  // oxlint-disable-next-line no-unused-private-class-members -- `start` calls it on the instance it made; oxlint sees only `this`
  private async handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    const recorded: WebRequest = {
      method: request.method,
      path,
      query: url.searchParams,
      headers: request.headers,
      body: request.method === "GET" || request.method === "HEAD" ? "" : await request.text(),
    };
    this.requests.push(recorded);
    const handler = this.routes.get(`${request.method} ${path}`) ?? this.routes.get(path);
    return handler ? handler(recorded) : new Response("Not found", { status: 404 });
  }
}

/** An RSS 2.0 document. */
export function rssFeed(title: string, items: { title: string; link: string; date: string; html: string }[]): Response {
  const entries = items
    .map(
      (item) =>
        `<item><title>${item.title}</title><link>${item.link}</link><guid>${item.link}</guid>` +
        `<pubDate>${new Date(item.date).toUTCString()}</pubDate><description><![CDATA[${item.html}]]></description></item>`,
    )
    .join("");
  return new Response(
    `<?xml version="1.0" encoding="utf-8"?><rss version="2.0"><channel><title>${title}</title>` +
      `<link>https://example.org/</link><description>${title}</description>${entries}</channel></rss>`,
    { headers: { "content-type": "application/rss+xml; charset=utf-8" } },
  );
}

/** A WAV of `seconds` of silence: what the fake voice speaks, so a test makes no sound. */
export function silentWav(seconds = 0.3, sampleRate = 8_000): Response {
  const samples = Math.round(seconds * sampleRate);
  const bytes = new Uint8Array(44 + samples * 2);
  const view = new DataView(bytes.buffer);
  const ascii = (offset: number, text: string) => {
    for (let index = 0; index < text.length; index++) view.setUint8(offset + index, text.charCodeAt(index));
  };
  ascii(0, "RIFF");
  view.setUint32(4, 36 + samples * 2, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  view.setUint32(16, 16, true); // PCM header size
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  ascii(36, "data");
  view.setUint32(40, samples * 2, true);
  return new Response(bytes, { headers: { "content-type": "audio/wav" } });
}
