/**
 * Page globals shared by the client, the page runtime and the plugin
 * (crates/tauri-plugin-understudy: `shadow-roots.js` registers the shadow
 * roots, `eval.rs` keeps evaluation jobs under `__understudyJobs`).
 */
/** The installed page runtime: `{ version, run }`. */
export const RUNTIME_GLOBAL = "__understudy";
/** Every shadow root the page attached, closed ones included. */
export const SHADOW_ROOTS_GLOBAL = "__understudyShadowRoots";
