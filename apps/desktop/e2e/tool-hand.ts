/**
 * The agent's tools in the test's own hands. The reader's message reaches the
 * app's agent as always; its model is the test, which calls one tool after
 * another through it and reads what each answers. So a tool runs the way a
 * model's call runs it: offered or found in the catalog, its arguments checked,
 * its cards shown in the conversation, its work done by the app's own host.
 */
import { expect, type Locator } from "@ahpx/understudy";
import { type ChatRequest, type FakeModel, lastUserText, type Reply } from "./fake-model";

/** How long the app may take to come back with a tool's answer. */
const ANSWER_MS = 30_000;

export interface ToolHand {
  /**
   * Calls `name` and resolves with what it answered. `meanwhile` is what the
   * reader does while the call waits: presses a card, mostly.
   */
  call<T = Record<string, unknown>>(
    name: string,
    args?: Record<string, unknown>,
    meanwhile?: () => Promise<unknown>,
  ): Promise<T>;
  /** Calls `name` where it has to fail, and resolves with what the model is told. */
  fail(name: string, args?: Record<string, unknown>): Promise<string>;
  /** Ends the reply, and waits until the reader sees its last words. */
  done(): Promise<void>;
}

/** Every tool a hand has called, by name, in this process. */
export const calledTools = new Set<string>();

let replies = 0;
/** Lets go of a reply whose test failed half-way, or the next test could send nothing. */
let letGo: (() => void) | undefined;

/** Sends a message in `chat`, the page or panel of a conversation, and answers it through the tools. */
export async function takeTools(
  model: FakeModel,
  agent: (request: ChatRequest) => boolean,
  chat: Locator,
): Promise<ToolHand> {
  letGo?.();
  const message = `Please see to item ${++replies}.`;
  const last = `Item ${replies} is done.`;
  /** The app's request, waiting for what to do next. */
  let asked = Promise.withResolvers<{ request: ChatRequest; answer: (reply: Reply) => void }>();
  let abandoned = false;
  letGo = () => {
    abandoned = true;
    void asked.promise.then(({ answer }) => answer({ text: last }));
  };
  model.respond(
    (request) => agent(request) && lastUserText(request).includes(message),
    (request) => {
      if (abandoned) return { text: last };
      const { promise, resolve } = Promise.withResolvers<Reply>();
      asked.resolve({ request, answer: resolve });
      return promise;
    },
  );
  const next = async (waitingFor: string) => {
    const late = Promise.withResolvers<never>();
    const timer = setTimeout(
      () => late.reject(new Error(`The app did not come back to the model within ${ANSWER_MS} ms: ${waitingFor}`)),
      ANSWER_MS,
    );
    try {
      return await Promise.race([asked.promise, late.promise]);
    } finally {
      clearTimeout(timer);
    }
  };
  const run = async (name: string, args: Record<string, unknown>, meanwhile?: () => Promise<unknown>) => {
    const turn = await next(name);
    asked = Promise.withResolvers();
    turn.answer({ toolCalls: [{ name, arguments: args }] });
    const [answered] = await Promise.all([next(`the answer of ${name}`), meanwhile?.()]);
    const result = answered.request.messages.at(-1);
    if (result?.role !== "tool") throw new Error(`The request after ${name} ends with no tool result`);
    return result.text;
  };
  const load = async (name: string) => {
    if ((await next("the first request")).request.tools.includes(name)) return;
    const found = await run("get_host_capabilities", { catalog: "tools", query: name });
    calledTools.add("get_host_capabilities");
    if (!(await next(name)).request.tools.includes(name))
      throw new Error(`The conversation does not have the tool ${name}: ${found.slice(0, 600)}`);
  };

  await chat.getByRole("textbox", { name: "Message" }).fill(message);
  await chat.getByRole("button", { name: "Send" }).click();
  return {
    async call<T>(name: string, args: Record<string, unknown> = {}, meanwhile?: () => Promise<unknown>) {
      await load(name);
      const text = await run(name, args, meanwhile);
      calledTools.add(name);
      try {
        return JSON.parse(text) as T;
      } catch {
        throw new Error(`${name} ${JSON.stringify(args)} failed: ${text.slice(0, 1_000)}`);
      }
    },
    async fail(name, args = {}) {
      await load(name);
      const text = await run(name, args);
      if (/^\s*[[{]/u.test(text)) throw new Error(`${name} was to fail, and answered ${text.slice(0, 400)}`);
      return text;
    },
    async done() {
      (await next("the last words")).answer({ text: last });
      letGo = undefined;
      await expect(chat.getByRole("paragraph").filter({ hasText: last })).toBeVisible();
    },
  };
}
