import { existsSync, readFileSync } from "node:fs";
import type { App, Profile, ReadyCheck } from "@ahpx/understudy";

/** An error line of the app's log, with its time and target taken off. */
const ERROR_LINE = /^(?:\[[^\]]*\])*\[ERROR\]\[[^\]]*\] ?(.*)$/;

/** The errors in `log` that no pattern of `expected` accounts for. */
export function unexpectedErrors(log: string, expected: readonly RegExp[]): string[] {
  return log
    .split("\n")
    .flatMap((line) => ERROR_LINE.exec(line)?.[1] ?? [])
    .filter((message) => !expected.some((pattern) => pattern.test(message)));
}

/**
 * `ready`, and from then on closing the app fails the run when it logged an error
 * its test did not expect. What a test does not look at still counts: an action
 * that failed behind a toast, a read that is tried again, a background task
 * that gave up. A restarted app goes on writing the same log and is asked
 * again.
 *
 * Enforced on macOS. Linux and Windows print the lines: what their systems lack
 * in CI (a keychain, a voice, a network) has not been told apart from faults yet.
 */
export function failOnUnexpectedErrors(
  ready: ReadyCheck,
  profile: Profile,
  expected: readonly RegExp[] = [],
): ReadyCheck {
  const read = () => (existsSync(profile.logFile) ? readFileSync(profile.logFile, "utf8") : "");
  // A resumed device brings its log along; what is in it was another launch's to answer for.
  const before = read().length;
  const watched = new WeakSet<App>();
  return async (app, timeout) => {
    if (!watched.has(app)) {
      watched.add(app);
      const close = app.close.bind(app);
      app.close = async () => {
        // Read before the profile goes with the app.
        const errors = unexpectedErrors(read().slice(before), expected);
        await close();
        if (errors.length === 0) return;
        const told = `The app logged errors no test expected (\`errors\` of launchReadAware):\n${errors.join("\n")}`;
        // Fails the run without failing `close`: the caller's cleanup after it still has to happen.
        if (process.platform === "darwin") void Promise.reject(new Error(told));
        else console.warn(told);
      };
    }
    await ready(app, timeout);
  };
}
