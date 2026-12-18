/** Runs the command-line tools that drive simulators and emulators. */

export class CommandError extends Error {
  constructor(
    readonly command: string[],
    readonly exitCode: number,
    readonly stderr: string,
  ) {
    super(`${command.join(" ")} exited with ${exitCode}${stderr ? `: ${stderr.trim()}` : ""}`);
    this.name = "CommandError";
  }
}

export interface CommandOptions {
  env?: Record<string, string>;
  /** Accept these exit codes besides 0. */
  allow?: number[];
}

/** Runs `command` to completion and returns its standard output as bytes. */
export async function runBytes(command: string[], options: CommandOptions = {}): Promise<Uint8Array> {
  const child = Bun.spawn(command, {
    env: options.env ? { ...process.env, ...options.env } : process.env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).bytes(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (exitCode !== 0 && !options.allow?.includes(exitCode)) throw new CommandError(command, exitCode, stderr);
  return stdout;
}

/** Runs `command` to completion and returns its standard output as text. */
export async function run(command: string[], options: CommandOptions = {}): Promise<string> {
  return new TextDecoder().decode(await runBytes(command, options));
}
