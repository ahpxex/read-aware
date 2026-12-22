/**
 * The IPC contract of the desktop app, as the native shell holds its answers
 * to it: `apps/desktop/src-tauri/ipc-contract.json`, which the desktop crate
 * generates from its Tauri commands (`src/ipc.rs`) and checks for staleness in
 * its own tests. For every command it registers it names the arguments the
 * command reads (a JSON Schema of the call's argument object, or a raw byte
 * body), what it answers (a JSON Schema, or raw bytes), and whether it can
 * fail; `errorCodes` lists every code a native failure can carry.
 *
 * The schemas are strict where serde is exact: a result has every field Rust
 * writes and no other, `null` where an `Option` is empty. Arguments may leave
 * out what Rust reads as optional, and carry nothing it does not read.
 *
 * Commands of Tauri's own plugins (`plugin:…|…`) are not the app's and are
 * outside the contract.
 */
import Ajv2020, { type ErrorObject, type ValidateFunction } from "ajv/dist/2020";
// Imported, not read from disk: the reader runtime suites run this in a browser too.
import contractFile from "../../../desktop/src-tauri/ipc-contract.json";

type Schema = Record<string, unknown> | boolean;

export type CommandContract = {
  /** The call's argument object, as the command deserializes it. */
  arguments?: Schema;
  /** Instead of arguments: the command reads the call's raw body. */
  body?: "bytes";
  /** Messages the command streams back through each `Channel` argument. */
  channels?: Record<string, Schema>;
  /** What the command answers, as Rust serializes it. */
  result?: Schema;
  /** Instead of a result: the command answers raw bytes. */
  response?: "bytes";
  /** `coded`: it can fail, with `{ code, message }`; `never`: it cannot. */
  failure: "coded" | "never";
};

type IpcContract = {
  errorCodes: string[];
  commands: Record<string, CommandContract>;
  $defs: Record<string, unknown>;
};

const CONTRACT_FILE = "apps/desktop/src-tauri/ipc-contract.json";

const contract = contractFile as unknown as IpcContract;
const errorCodes = new Set(contract.errorCodes);

/** A command of one of Tauri's plugins (events, log, dialog, http, …): not in the app's contract. */
export function isPluginCommand(command: string): boolean {
  return command.startsWith("plugin:");
}

/** The contract of one of the app's commands; throws, naming close matches, for one the app does not register. */
export function commandContract(command: string): CommandContract {
  const found = contract.commands[command];
  if (found) return found;
  const near = Object.keys(contract.commands)
    .map((name) => [name, distance(name, command)] as const)
    .filter(([, d]) => d <= Math.max(2, Math.floor(command.length / 4)))
    .sort((a, b) => a[1] - b[1])
    .slice(0, 3)
    .map(([name]) => name);
  throw new Error(
    `${command} is not a command the desktop app registers (${CONTRACT_FILE})` +
      (near.length > 0 ? `; did you mean ${near.join(", ")}?` : ""),
  );
}

/** Whether the native side can fail `command` with `code`; throws saying why not. */
export function checkFailure(command: string, code: string): void {
  const { failure } = commandContract(command);
  if (failure === "never") throw new Error(`${command} cannot fail: it does not return a Result (${CONTRACT_FILE})`);
  if (!errorCodes.has(code))
    throw new Error(
      `${command} cannot fail with ${code}: no native code sends it (${CONTRACT_FILE} lists every code a CommandError is made with)`,
    );
}

/** What is wrong with `args` as the arguments of a call to `command`, one line per problem; empty when nothing is. */
export function argumentProblems(command: string, args: unknown): string[] {
  const shape = commandContract(command);
  if (shape.body === "bytes") {
    return isBytes(args) ? [] : [`${command} reads a raw byte body; the call sent ${describe(args)}`];
  }
  if (isBytes(args)) return [`${command} reads named arguments; the call sent a raw byte body`];
  return problems(validator(command, "arguments", shape.arguments), wire(args ?? {}), "arguments");
}

/** What is wrong with `value` as an answer of `command`; empty when nothing is. */
export function resultProblems(command: string, value: unknown): string[] {
  const shape = commandContract(command);
  if (shape.response === "bytes") {
    return isBytes(value) ? [] : [`${command} answers raw bytes; the answer is ${describe(value)}`];
  }
  return problems(validator(command, "result", shape.result), wire(value), "result");
}

/**
 * A value as it crosses the bridge: JSON, which has no `undefined` (a
 * command without a result answers `null`) and turns a `Channel` into its
 * id. Raw bytes cross as an `ArrayBuffer`.
 */
export function wire(value: unknown): unknown {
  if (value === undefined) return null;
  if (value instanceof ArrayBuffer) return value;
  if (ArrayBuffer.isView(value)) return value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength);
  return JSON.parse(JSON.stringify(value));
}

function isBytes(value: unknown): boolean {
  return value instanceof ArrayBuffer || ArrayBuffer.isView(value);
}

function describe(value: unknown): string {
  if (value === null || value === undefined) return String(value);
  if (Array.isArray(value)) return "an array";
  return `a ${typeof value === "object" ? (value.constructor?.name ?? "object") : typeof value}`;
}

// Integer formats schemars writes for Rust's number types: serde refuses a
// value outside the type's range, so the contract does too.
const INTEGER_RANGES: Record<string, [number, number]> = {
  int8: [-128, 127],
  int16: [-32768, 32767],
  int32: [-2147483648, 2147483647],
  int64: [Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER],
  uint8: [0, 255],
  uint16: [0, 65535],
  uint32: [0, 4294967295],
  uint64: [0, Number.MAX_SAFE_INTEGER],
  uint: [0, Number.MAX_SAFE_INTEGER],
  int: [Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER],
};

// Strict about the schemas themselves (unknown keywords and formats fail);
// `strictTypes` off because a `$ref` site closes the referenced object
// without restating its `type` (see `close` in src/ipc.rs).
const ajv = new Ajv2020({ allErrors: true, verbose: true, strict: true, strictTypes: false, discriminator: true });
for (const [format, [min, max]] of Object.entries(INTEGER_RANGES))
  ajv.addFormat(format, { type: "number", validate: (n: number) => Number.isInteger(n) && n >= min && n <= max });
// f32/f64: any JSON number.
for (const format of ["float", "double"]) ajv.addFormat(format, { type: "number", validate: () => true });

const compiled = new Map<string, ValidateFunction>();

function validator(command: string, part: "arguments" | "result", schema: Schema | undefined): ValidateFunction {
  const key = `${command} ${part}`;
  let validate = compiled.get(key);
  if (!validate) {
    if (schema === undefined) throw new Error(`${CONTRACT_FILE} gives ${command} no ${part}`);
    // The schemas refer to the shared definitions as `#/$defs/…` of the
    // contract file; compiled with them, those resolve the same way here.
    const root = typeof schema === "boolean" ? { allOf: [schema] } : schema;
    validate = ajv.compile(withDiscriminators({ ...root, $defs: contract.$defs }));
    compiled.set(key, validate);
  }
  return validate;
}

/**
 * Serde's internally tagged enums are a `oneOf` of objects that each fix the
 * tag to a constant. Telling the validator which property is the tag makes it
 * check the value against the one variant the tag names, so a mistake inside
 * a variant is reported as that, not as every other variant's mismatch.
 */
function withDiscriminators<T>(schema: T): T {
  if (Array.isArray(schema)) return schema.map(withDiscriminators) as T;
  if (schema === null || typeof schema !== "object") return schema;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema)) out[key] = withDiscriminators(value);
  const branches = out.oneOf;
  if (Array.isArray(branches) && branches.length > 1 && out.discriminator === undefined) {
    const tags = branches.map((branch) => {
      const { properties, required } = (branch ?? {}) as {
        properties?: Record<string, { const?: unknown }>;
        required?: string[];
      };
      return Object.entries(properties ?? {})
        .filter(([name, property]) => typeof property?.const === "string" && required?.includes(name))
        .map(([name]) => name);
    });
    const tag = tags[0]?.find((name) => tags.every((names) => names.includes(name)));
    if (tag) {
      out.discriminator = { propertyName: tag };
      // A struct with the enum flattened into it declares its own fields
      // beside the `oneOf`. The validator loses track of those once it takes
      // any variant but the first (they come out as unread), so each variant
      // states them itself, which is the same schema.
      const { properties, required = [] } = out as { properties?: object; required?: string[] };
      if (properties) {
        out.oneOf = (branches as Array<{ properties?: object; required?: string[] }>).map((branch) => ({
          ...branch,
          properties: { ...properties, ...branch.properties },
          required: [...new Set([...required, ...(branch.required ?? [])])],
        }));
        delete out.properties;
        delete out.required;
      }
    }
  }
  return out as T;
}

function problems(validate: ValidateFunction, value: unknown, part: "arguments" | "result"): string[] {
  if (validate(value)) return [];
  return explain(validate.errors ?? [], value, part);
}

/** Ajv's errors, narrowed to what a reader needs: the field, and what it should be. */
function explain(errors: ErrorObject[], value: unknown, part: "arguments" | "result"): string[] {
  // Where a value fails every branch of an `anyOf` (an `Option<Struct>`, an
  // untagged enum), say why it fails the branches that describe its kind,
  // not that it is not `null` either.
  const typed = errors.filter((error) => !["anyOf", "oneOf", "discriminator"].includes(error.keyword));
  const specific = typed.filter(
    (error) =>
      !(
        error.keyword === "type" &&
        typed.some((other) => other !== error && other.instancePath.startsWith(error.instancePath))
      ),
  );
  // A property the type does declare is reported as unevaluated only because
  // something else about the object failed; that failure is the one to show.
  const real = specific.filter(
    (error) =>
      error.keyword !== "unevaluatedProperties" ||
      !declared(error.parentSchema).has(
        String((error.params as { unevaluatedProperty?: unknown }).unevaluatedProperty),
      ),
  );
  const shown = real.length > 0 ? real : errors;
  const lines = shown.map((error) => {
    const at = error.instancePath || "(the value)";
    const params = error.params as Record<string, unknown>;
    switch (error.keyword) {
      case "required":
        return `${error.instancePath}/${String(params.missingProperty)}: missing; ${
          part === "result" ? "the native side always sends it" : "the command requires it"
        }`;
      case "unevaluatedProperties":
      case "additionalProperties": {
        const field = String(params.unevaluatedProperty ?? params.additionalProperty);
        return `${error.instancePath}/${field}: ${
          part === "result" ? "the native side never sends it" : "the command does not read it"
        }`;
      }
      case "type":
        return `${at}: must be ${String(params.type)}, is ${JSON.stringify(pick(value, error.instancePath))}`;
      case "const":
      case "enum":
        return `${at}: must be ${JSON.stringify(params.allowedValue ?? params.allowedValues)}, is ${JSON.stringify(pick(value, error.instancePath))}`;
      default:
        return `${at}: ${error.message ?? error.keyword}`;
    }
  });
  return [...new Set(lines)];
}

/** The property names a schema declares, through references and in-place subschemas. */
function declared(schema: unknown, seen = new Set<unknown>()): Set<string> {
  const names = new Set<string>();
  if (schema === null || typeof schema !== "object" || seen.has(schema)) return names;
  seen.add(schema);
  const node = schema as Record<string, unknown>;
  for (const name of Object.keys((node.properties as object | undefined) ?? {})) names.add(name);
  if (typeof node.$ref === "string") {
    const target = pick({ $defs: contract.$defs }, node.$ref.slice(1));
    for (const name of declared(target, seen)) names.add(name);
  }
  for (const keyword of ["allOf", "anyOf", "oneOf"]) {
    for (const branch of (node[keyword] as unknown[] | undefined) ?? []) {
      for (const name of declared(branch, seen)) names.add(name);
    }
  }
  return names;
}

function pick(value: unknown, pointer: string): unknown {
  let current = value;
  for (const part of pointer.split("/").slice(1)) {
    const key = part.replaceAll("~1", "/").replaceAll("~0", "~");
    current = (current as Record<string, unknown> | undefined)?.[key];
  }
  return current;
}

function distance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let previous = row[0]!;
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const current = row[j]!;
      row[j] = Math.min(row[j]! + 1, row[j - 1]! + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1));
      previous = current;
    }
  }
  return row[b.length]!;
}
