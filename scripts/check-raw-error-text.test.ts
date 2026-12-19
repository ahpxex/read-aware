import { expect, test } from "bun:test";
import { findRawErrorText } from "./check-raw-error-text";

const lines = (source: string, file = "fixture.tsx") => findRawErrorText(file, source).map((finding) => finding.line);

test("a caught failure's own text in a toast, a state setter or JSX is reported", () => {
  expect(
    lines(
      [
        "try { await run(); } catch (error) {",
        "  toast({ variant: 'destructive', title: t('failed'), description: error instanceof Error ? error.message : t('fallback') });",
        "  toast({ title: String(error) });",
        "  setError(`Import failed: ${error}`);",
        "  setStatus(error.message);",
        "  return <InlineError>{error.message}</InlineError>;",
        "}",
        "void work.catch((reason) => toast.error({ description: reason.message }));",
        "void work.then(done, (err) => setMessage(String(err)));",
      ].join("\n"),
    ),
  ).toEqual([2, 3, 4, 5, 6, 8, 9]);
});

test("localized copy, logs and a documented diagnostics surface pass", () => {
  expect(
    lines(
      [
        "try { await run(); } catch (error) {",
        "  log.error('export failed', error.message);",
        "  console.error(String(error));",
        "  toast({ description: describeError(error, { fallback: t('exportError') }).body });",
        "  setError(describeError(error).body);",
        "  setFailure(error);",
        "  throw new AppError('x/y', `wrapped: ${error.message}`);",
        "  // raw error text: the diagnostics view shows the developer detail on purpose.",
        "  setDetail(error.message);",
        "}",
        "const shown = <p>{state.error.message}</p>;",
        "void work.catch((error) => log.warn('failed', error));",
      ].join("\n"),
    ),
  ).toEqual([]);
});
