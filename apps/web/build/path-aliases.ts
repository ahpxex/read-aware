import { fileURLToPath } from "node:url";
import type { Alias } from "vite";

const web = (path: string) => `${fileURLToPath(new URL(`../${path}`, import.meta.url))}/`;

/**
 * Vite's side of the path aliases declared in tsconfig.json
 * (compilerOptions.paths): `@/` is src/, `@tests/` the shared test helpers and
 * fixtures, `@foliate/` the reader engine source. Every Vite run over the app's
 * sources takes them from here, including builds made with `configFile: false`.
 */
export const pathAliases: Alias[] = [
  { find: /^@\//, replacement: web("src") },
  { find: /^@tests\//, replacement: web("tests") },
  { find: /^@foliate\//, replacement: web("foliate-js/src") },
];
