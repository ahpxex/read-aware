/**
 * Keeps the app's error vocabulary and the native side's in step.
 *
 * The desktop crate's IPC contract (`apps/desktop/src-tauri/ipc-contract.json`,
 * generated from the Rust sources, see `src/ipc.rs`) lists every code a native
 * command can fail with. `NATIVE_ERROR_CODES` in `packages/core/src/errors.ts`
 * is the app's list of the same codes. A code Rust sends that the app does not
 * declare reaches the user as a generic failure nobody decided on; a code the
 * app declares as native that no Rust code sends is handling for a failure
 * that cannot happen. Either fails this check.
 *
 *   bun scripts/check-native-error-codes.ts
 */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { NATIVE_ERROR_CODES } from "../packages/core/src/errors";

const ROOT = resolve(import.meta.dir, "..");
const CONTRACT = "apps/desktop/src-tauri/ipc-contract.json";

const native = new Set<string>(JSON.parse(readFileSync(join(ROOT, CONTRACT), "utf8")).errorCodes);
const declared = new Set(NATIVE_ERROR_CODES);

const problems = [
  ...[...native]
    .filter((code) => !declared.has(code))
    .map(
      (code) =>
        `${code}: a native command fails with it; declare it in packages/core/src/errors.ts and list it in NATIVE_ERROR_CODES`,
    ),
  ...[...declared]
    .filter((code) => !native.has(code))
    .map((code) => `${code}: NATIVE_ERROR_CODES lists it, but no Rust code sends it (${CONTRACT})`),
  ...(declared.size === NATIVE_ERROR_CODES.length ? [] : ["NATIVE_ERROR_CODES lists a code twice"]),
];

if (problems.length > 0) {
  console.error(`Native error codes and @read-aware/core disagree:\n  ${problems.join("\n  ")}`);
  console.error(
    "\nThe contract is regenerated with `READAWARE_WRITE_IPC_CONTRACT=1 cargo test -p read-aware-desktop --lib ipc::`.",
  );
  process.exit(1);
}
console.log(`Native error codes: ${native.size}, all declared in @read-aware/core.`);
