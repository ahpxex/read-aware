#!/usr/bin/env bun
/**
 * `understudy`: drive a running app from a shell, for agents and quick checks,
 * launch isolated instances, and run the end-to-end tests. App specifics come
 * from the nearest `understudy.config.ts` (or --config).
 */
import { join } from "node:path";
import { parseArgs } from "node:util";
import { App } from "./app";
import { loadConfig } from "./config";
import { Endpoint, UnderstudyError } from "./endpoint";
import { closeIsolated, type Viewport } from "./launch";
import { runTests } from "./runner";
import { defaultSessionPath, readSession } from "./session";
import type { Handshake } from "./supervisor";

const SUPERVISOR = join(import.meta.dir, "supervisor.ts");

const USAGE = `Usage: understudy [options] <command> [arguments]

Drives the app of --session, of --identifier, or else the config's development
build (devIdentifier).

Commands:
  status                           the connected app and its window
  snapshot [selector]              ARIA tree; [ref=eN] handles work as ref=eN selectors
  click <selector> [--double|--right]
                                   click, after waiting until the element can take it
  fill <selector> <text>           replace an input's or editable region's text
  type <text> [--into <selector>]  type into the focused element (or the selector)
  press <key> [--on <selector>]    press a key or chord, e.g. Enter, ArrowRight, ControlOrMeta+K
  hover <selector>
  select-text <selector> [text]    drag-select the element's text, or the first [text] in it
  check <selector> | uncheck <selector>
  select <selector> <value...>     choose options of a native <select>
  wait <selector> [--state visible|hidden|attached|detached]
  text <selector>                  rendered text of one element
  count <selector>                 matches now, without waiting
  describe <selector>              role, accessible name, visibility and box
  eval <expression>                evaluate in the page; prints JSON
  invoke <command> [json-args]     call a Tauri command as the frontend does
  screenshot <file>                capture the webview (.png or .jpg)
  viewport [<width>x<height>]      print or set the window's viewport
  launch [--viewport WxH] [-- <app arguments>]
                                   start an isolated instance in the background through
                                   the config; prints its session file for --session
  close                            quit the app, and remove the profile of one that launch started
  test [filter...] [bun test options]
                                   prepare once, then run the config's test files in parallel

Selectors: role=button[name="Import"], text=Library, text="Exact", label=…, placeholder=…,
title=…, alt=…, testid=…, ref=e12, css=… or bare CSS; chain with " >> ", pick with nth=0,
enter iframes with "frame".

Options:
  --config <file>       project config (default: the nearest understudy.config.ts)
  --session <file>      session file of the app to drive
  --identifier <id>     app identity whose default session to use
  --timeout <ms>        auto-wait limit for actions and waits (default 10000)
  --help`;

const OPTIONS = {
  config: { type: "string" },
  session: { type: "string" },
  identifier: { type: "string" },
  timeout: { type: "string" },
  double: { type: "boolean" },
  right: { type: "boolean" },
  into: { type: "string" },
  on: { type: "string" },
  state: { type: "string" },
  viewport: { type: "string" },
  help: { type: "boolean" },
} as const;

// Arguments after `--` belong to the app (`launch`) and are not parsed here.
const separator = process.argv.indexOf("--", 2);
const passThrough = separator >= 0 ? process.argv.slice(separator + 1) : [];
const cliArgs = separator >= 0 ? process.argv.slice(2, separator) : process.argv.slice(2);
const command = parseArgs({ args: cliArgs, allowPositionals: true, strict: false, options: OPTIONS }).positionals[0];
// `test` keeps --config and hands every other argument to the runner.
const testArgs: string[] = [];
const ownArgs: string[] = [];
if (command === "test") {
  let commandSeen = false;
  for (let index = 0; index < cliArgs.length; index++) {
    const arg = cliArgs[index];
    if (arg === "--config") ownArgs.push(arg, cliArgs[++index] ?? "");
    else if (arg.startsWith("--config=") || (arg === "test" && !commandSeen)) {
      ownArgs.push(arg);
      commandSeen ||= arg === "test";
    } else testArgs.push(arg);
  }
}
const { values: flags, positionals } = parseArgs({
  args: command === "test" ? ownArgs : cliArgs,
  allowPositionals: true,
  options: OPTIONS,
});

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

function parseSize(value: string): { width: number; height: number } {
  const match = /^(\d+)x(\d+)$/.exec(value);
  if (!match) fail(`Expected <width>x<height>, got ${value}`);
  return { width: Number(match[1]), height: Number(match[2]) };
}

async function sessionPath(): Promise<string> {
  if (flags.session) return flags.session;
  if (flags.identifier) return defaultSessionPath(flags.identifier);
  const { config, path } = await loadConfig(flags.config);
  if (!config.devIdentifier) fail(`${path} names no devIdentifier; pass --session or --identifier`);
  return defaultSessionPath(config.devIdentifier);
}

async function connect(): Promise<App> {
  const app = await App.connect({ session: await sessionPath() });
  if (flags.timeout) app.defaultTimeout = Number(flags.timeout);
  return app;
}

/**
 * Starts an isolated instance under a detached supervisor (supervisor.ts) and
 * resolves its session file once the app is ready; the instance keeps running
 * after this process exits, until `close`.
 */
async function launchInBackground(options: { viewport?: Viewport; args: string[] }): Promise<string> {
  const { path } = await loadConfig(flags.config);
  const supervisor = Bun.spawn([process.execPath, SUPERVISOR, path, JSON.stringify(options)], {
    detached: true,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "ignore",
  });
  let output = "";
  const decoder = new TextDecoder();
  const reader = supervisor.stdout.getReader();
  let handshake: Handshake | undefined;
  while (!handshake) {
    const { done, value } = await reader.read();
    if (done) break;
    output += decoder.decode(value, { stream: true });
    const end = output.indexOf("\n");
    if (end >= 0) handshake = JSON.parse(output.slice(0, end)) as Handshake;
  }
  await reader.cancel();
  supervisor.unref();
  if (handshake && "session" in handshake) return handshake.session;
  throw new Error(handshake?.error ?? "The launcher exited before the app was ready");
}

function need(index: number, name: string): string {
  const value = positionals[index];
  if (value === undefined) fail(`Missing ${name}.\n\n${USAGE}`);
  return value;
}

function print(value: unknown): void {
  console.log(typeof value === "string" ? value : JSON.stringify(value, null, 2));
}

async function main(): Promise<void> {
  if (flags.help || !command) {
    console.log(USAGE);
    return;
  }
  if (command === "test") {
    process.exit(await runTests(await loadConfig(flags.config), testArgs));
  }
  if (command === "launch") {
    print(
      await launchInBackground({
        viewport: flags.viewport ? parseSize(flags.viewport) : undefined,
        args: passThrough,
      }),
    );
    return;
  }
  if (command === "close") {
    const session = readSession(await sessionPath());
    if (!session.isolated) {
      await new Endpoint(session).quit();
      return;
    }
    if (!session.root) fail("The isolated session does not name its profile root");
    if (!(await closeIsolated(session.root, { session }))) {
      console.error(`Left ${session.root} in place: \`understudy launch\` did not create it.`);
    }
    return;
  }
  const app = await connect();
  switch (command) {
    case "status":
      print({ ...(await app.endpoint.info()), window: await app.viewport() });
      break;
    case "snapshot":
      print(await app.snapshot({ selector: positionals[1] }));
      break;
    case "click":
      await app
        .locator(need(1, "selector"))
        .click({ clickCount: flags.double ? 2 : 1, button: flags.right ? "right" : "left" });
      break;
    case "fill":
      await app.locator(need(1, "selector")).fill(need(2, "text"));
      break;
    case "type":
      if (flags.into) await app.locator(flags.into).pressSequentially(need(1, "text"));
      else await app.keyboard.type(need(1, "text"));
      break;
    case "press":
      if (flags.on) await app.locator(flags.on).press(need(1, "key"));
      else await app.keyboard.press(need(1, "key"));
      break;
    case "hover":
      await app.locator(need(1, "selector")).hover();
      break;
    case "select-text":
      await app.locator(need(1, "selector")).selectText({ text: positionals[2] });
      break;
    case "check":
    case "uncheck":
      await app.locator(need(1, "selector")).setChecked(command === "check");
      break;
    case "select":
      print(await app.locator(need(1, "selector")).selectOption(positionals.slice(2)));
      break;
    case "wait": {
      const state = (flags.state ?? "visible") as "visible" | "hidden" | "attached" | "detached";
      if (!["visible", "hidden", "attached", "detached"].includes(state)) fail(`Unknown state ${state}`);
      await app.locator(need(1, "selector")).waitFor({ state });
      break;
    }
    case "text":
      print(await app.locator(need(1, "selector")).innerText());
      break;
    case "count":
      print(await app.locator(need(1, "selector")).count());
      break;
    case "describe":
      print(await app.locator(need(1, "selector")).describe());
      break;
    case "eval":
      print(await app.evaluate(need(1, "expression")));
      break;
    case "invoke":
      print(await app.invoke(need(1, "command"), positionals[2] ? JSON.parse(positionals[2]) : {}));
      break;
    case "screenshot": {
      const file = need(1, "file");
      await app.screenshot({ path: file });
      print(file);
      break;
    }
    case "viewport":
      print(positionals[1] ? await app.setViewport(parseSize(positionals[1])) : await app.viewport());
      break;
    default:
      fail(`Unknown command ${command}.\n\n${USAGE}`);
  }
}

main().catch((error: unknown) => {
  if (error instanceof UnderstudyError) fail(`${error.code}: ${error.message}`);
  fail(error instanceof Error ? (error.stack ?? error.message) : String(error));
});
