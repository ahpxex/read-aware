import type { IncomingMessage, ServerResponse } from "node:http";

/** One API route group: answers the request and returns true, or returns false to let the next group try. */
export type ApiHandler = (req: IncomingMessage, res: ServerResponse, url: URL) => Promise<boolean>;

export function sendJson(res: ServerResponse, value: unknown, status = 200): void {
  res.statusCode = status;
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(value));
}

export async function readRequestJson(req: IncomingMessage, maxChars = 100_000): Promise<unknown> {
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (body.length > maxChars) throw new Error("request body is too large");
  }
  if (!body) return {};
  return JSON.parse(body);
}
