/**
 * A local stand-in for an OpenAI-compatible model service, for the end-to-end
 * tests of ReadAware's AI features. The app reaches it through its "Custom"
 * provider (chat completions API), so the request path is the product's own:
 * settings → account → agent runtime → native HTTP.
 *
 * Tests script replies with `respond`, and assert on what the app sent through
 * `requests`. A request no rule matches is recorded in `unscripted` and
 * answered with an error, so a test never passes on a reply it did not write.
 */

/** One message of a chat completions request, with its content flattened to text. */
export interface ChatMessage {
  role: string;
  text: string;
  toolCalls: { id: string; name: string; arguments: string }[];
  toolCallId?: string;
}

export interface ChatRequest {
  model: string;
  messages: ChatMessage[];
  /** Names of the tools the request offers. */
  tools: string[];
  stream: boolean;
  /** When it arrived (`Date.now()`). */
  receivedAt: number;
  body: Record<string, unknown>;
}

/** What the model answers: text or calls of the request's tools, after a thought where it shows one, or an HTTP error. */
export type Reply =
  | { text: string; thought?: string }
  | { toolCalls: { name: string; arguments: Record<string, unknown> }[]; thought?: string }
  | { error: { status: number; message: string } };

interface Rule {
  when: (request: ChatRequest) => boolean;
  reply: (request: ChatRequest) => Reply | Promise<Reply>;
  /** Replies left; a rule without a limit answers every match. */
  remaining?: number;
  delayMs?: number;
  paceMs?: number;
  startAfter?: Promise<unknown>;
  finishAfter?: Promise<unknown>;
}

export interface RespondOptions {
  /** Answer this many matching requests, then stop matching. */
  times?: number;
  /** Wait this long before answering, as a real model takes seconds to reply. */
  delayMs?: number;
  /** Pause between two pieces of a streamed answer, as a real model writes; at once otherwise. */
  paceMs?: number;
  /** Say nothing before this settles: the test decides what happens while the model thinks. */
  startAfter?: Promise<unknown>;
  /** Hold the last words of a streamed answer until this settles: what happens while it is written. */
  finishAfter?: Promise<unknown>;
}

export const FAKE_MODEL_ID = "understudy-fake";
export const FAKE_API_KEY = "sk-understudy-fake";

export class FakeModel {
  readonly requests: ChatRequest[] = [];
  readonly unscripted: ChatRequest[] = [];
  private readonly rules: Rule[] = [];
  private callCount = 0;

  private constructor(private readonly server: ReturnType<typeof Bun.serve>) {}

  /** Listens on a free loopback port, or on `port`. */
  static start(port = 0): FakeModel {
    let model: FakeModel | undefined;
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port,
      // A test may hold an answer for as long as it needs.
      idleTimeout: 0,
      fetch: (request) => {
        if (!model) return new Response("Starting", { status: 503 });
        return model.handle(request);
      },
    });
    model = new FakeModel(server);
    return model;
  }

  /** What the app's "Base URL" field takes. */
  get baseUrl(): string {
    return `http://127.0.0.1:${this.server.port}/v1`;
  }

  /**
   * Answers the requests `when` accepts. The rule added last is tried first, so
   * a test's specific rule overrides the general ones its file set up.
   */
  respond(
    when: (request: ChatRequest) => boolean,
    reply: Reply | ((request: ChatRequest) => Reply | Promise<Reply>),
    options: RespondOptions = {},
  ): void {
    this.rules.push({
      when,
      reply: typeof reply === "function" ? reply : () => reply,
      remaining: options.times,
      delayMs: options.delayMs,
      paceMs: options.paceMs,
      startAfter: options.startAfter,
      finishAfter: options.finishAfter,
    });
  }

  /** The requests whose last user message contains `text`. */
  asked(text: string | RegExp): ChatRequest[] {
    return this.requests.filter((request) => matches(lastUserText(request), text));
  }

  /** Stops listening and closes the connections still open. */
  async stop(): Promise<void> {
    await this.server.stop(true);
  }

  // oxlint-disable-next-line no-unused-private-class-members -- `start` calls it on the instance it made; oxlint sees only `this`
  private async handle(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname.replace(/\/+$/, "");
    if (request.headers.get("authorization") !== `Bearer ${FAKE_API_KEY}`) {
      return error(401, "invalid_api_key", "The fake model only accepts its own key.");
    }
    if (request.method === "GET" && path === "/v1/models") {
      return Response.json({ object: "list", data: [{ id: FAKE_MODEL_ID, object: "model", owned_by: "understudy" }] });
    }
    if (request.method !== "POST" || path !== "/v1/chat/completions") {
      return error(404, "not_found", `The fake model does not serve ${request.method} ${path}.`);
    }
    const body = (await request.json()) as Record<string, unknown>;
    const chat = parseRequest(body);
    this.requests.push(chat);
    const rule = this.rules.findLast((candidate) => candidate.remaining !== 0 && candidate.when(chat));
    if (!rule) {
      this.unscripted.push(chat);
      return error(
        400,
        "unscripted",
        `No scripted reply matches this request (last user message: ${JSON.stringify(lastUserText(chat).slice(0, 200))}).`,
      );
    }
    if (rule.remaining !== undefined) rule.remaining -= 1;
    if (rule.delayMs) await Bun.sleep(rule.delayMs);
    await rule.startAfter;
    const reply = await rule.reply(chat);
    if ("error" in reply) return error(reply.error.status, "scripted", reply.error.message);
    return chat.stream ? this.stream(chat, reply, rule) : Response.json(this.completion(chat, reply));
  }

  private toolCalls(reply: Reply) {
    if (!("toolCalls" in reply)) return undefined;
    return reply.toolCalls.map((call) => ({
      id: `call_${++this.callCount}`,
      type: "function",
      function: { name: call.name, arguments: JSON.stringify(call.arguments) },
    }));
  }

  private completion(chat: ChatRequest, reply: Exclude<Reply, { error: unknown }>) {
    const toolCalls = this.toolCalls(reply);
    return {
      id: `chatcmpl-${Date.now()}`,
      object: "chat.completion",
      created: Math.floor(Date.now() / 1000),
      model: chat.model,
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content: "text" in reply ? reply.text : null,
            ...(toolCalls ? { tool_calls: toolCalls } : {}),
          },
          finish_reason: toolCalls ? "tool_calls" : "stop",
        },
      ],
      usage: USAGE,
    };
  }

  private stream(
    chat: ChatRequest,
    reply: Exclude<Reply, { error: unknown }>,
    { paceMs = 0, finishAfter }: Pick<Rule, "paceMs" | "finishAfter">,
  ): Response {
    const id = `chatcmpl-${Date.now()}`;
    const created = Math.floor(Date.now() / 1000);
    const chunk = (delta: Record<string, unknown>, finish: string | null = null, extra: Record<string, unknown> = {}) =>
      `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model: chat.model, choices: [{ index: 0, delta, finish_reason: finish }], ...extra })}\n\n`;
    const events: string[] = [chunk({ role: "assistant", content: "" })];
    if (reply.thought) events.push(chunk({ reasoning_content: reply.thought }));
    const toolCalls = this.toolCalls(reply);
    if (toolCalls) {
      toolCalls.forEach((call, index) => events.push(chunk({ tool_calls: [{ index, ...call }] })));
    } else if ("text" in reply) {
      // Several deltas, the way a model streams, so the UI's incremental path runs.
      for (const piece of reply.text.match(/[\s\S]{1,24}/g) ?? []) events.push(chunk({ content: piece }));
    }
    const last = events.length - 1;
    events.push(chunk({}, toolCalls ? "tool_calls" : "stop"));
    events.push(
      `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model: chat.model, choices: [], usage: USAGE })}\n\n`,
    );
    events.push("data: [DONE]\n\n");
    const encoder = new TextEncoder();
    let gone = false;
    const body = new ReadableStream<Uint8Array>({
      async start(controller) {
        for (const [index, event] of events.entries()) {
          if (paceMs > 0) await Bun.sleep(paceMs);
          if (index === last) await finishAfter;
          // The reader stopped the answer, or the app closed.
          if (gone) return;
          controller.enqueue(encoder.encode(event));
        }
        controller.close();
      },
      cancel() {
        gone = true;
      },
    });
    return new Response(body, {
      headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache" },
    });
  }
}

const USAGE = { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 };

function error(status: number, code: string, message: string): Response {
  return Response.json({ error: { message, type: "invalid_request_error", code } }, { status });
}

function matches(text: string, pattern: string | RegExp): boolean {
  return typeof pattern === "string" ? text.includes(pattern) : pattern.test(text);
}

/** The text of the request's last user message. */
export function lastUserText(request: ChatRequest): string {
  return request.messages.findLast((message) => message.role === "user")?.text ?? "";
}

/** The request's system prompt (system and developer messages). */
export function systemText(request: ChatRequest): string {
  return request.messages
    .filter((message) => message.role === "system" || message.role === "developer")
    .map((message) => message.text)
    .join("\n");
}

/** Whether the request is the next turn after a call of the tool `name`: it carries that tool's result. */
export function hasToolResult(request: ChatRequest, name: string): boolean {
  const called = new Set(
    request.messages.flatMap((message) =>
      message.toolCalls.filter((call) => call.name === name).map((call) => call.id),
    ),
  );
  return request.messages.some(
    (message) => message.role === "tool" && message.toolCallId !== undefined && called.has(message.toolCallId),
  );
}

/** The text of the tool result answering the last call of `name`. */
export function toolResult(request: ChatRequest, name: string): string | undefined {
  const calls = request.messages.flatMap((message) => message.toolCalls.filter((call) => call.name === name));
  const last = calls.at(-1);
  if (!last) return undefined;
  return request.messages.find((message) => message.role === "tool" && message.toolCallId === last.id)?.text;
}

function parseRequest(body: Record<string, unknown>): ChatRequest {
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const tools = Array.isArray(body.tools) ? body.tools : [];
  return {
    model: typeof body.model === "string" ? body.model : "",
    stream: body.stream === true,
    receivedAt: Date.now(),
    tools: tools.flatMap((tool) => {
      const name = (tool as { function?: { name?: unknown } }).function?.name;
      return typeof name === "string" ? [name] : [];
    }),
    messages: messages.map((raw) => {
      const message = raw as Record<string, unknown>;
      const calls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
      return {
        role: typeof message.role === "string" ? message.role : "",
        text: contentText(message.content),
        toolCalls: calls.map((raw) => {
          const call = raw as { id?: unknown; function?: { name?: unknown; arguments?: unknown } };
          return {
            id: stringOr(call.id),
            name: stringOr(call.function?.name),
            arguments: stringOr(call.function?.arguments),
          };
        }),
        ...(typeof message.tool_call_id === "string" ? { toolCallId: message.tool_call_id } : {}),
      };
    }),
    body,
  };
}

function stringOr(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      const record = part as { type?: unknown; text?: unknown };
      return typeof record.text === "string" ? record.text : "";
    })
    .join("");
}
