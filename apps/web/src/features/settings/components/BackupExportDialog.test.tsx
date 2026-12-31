/** The backup's password form: the rule is on screen from the start, and what is wrong is said on its field. */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { useBackupExport } from "../hooks/useBackupExport";
import { BackupExportDialog } from "./BackupExportDialog";

let app: AppDom;
let flow: ReturnType<typeof useBackupExport>;
beforeEach(async () => {
  app = await installAppDom();
});
afterEach(() => app.cleanup());

function Export() {
  flow = useBackupExport();
  return <BackupExportDialog flow={flow} />;
}

test("a password that is short, long or typed differently is told apart, and its field has the keyboard", async () => {
  await app.render(<Export />);
  let saving!: Promise<boolean>;
  await act(async () => {
    saving = flow.request();
  });
  const password = await app.screen.findByLabelText("Backup password");
  const confirmation = app.screen.getByLabelText("Confirm password");
  const save = app.screen.getByRole("button", { name: "Choose where to save…" });
  const help = () => app.document.getElementById(password.getAttribute("aria-describedby")!)?.textContent;
  const rule = help();
  expect(rule).toContain("12");

  await app.user.type(password, "short");
  await app.user.click(save);
  const short = help();
  expect(confirmation.getAttribute("aria-invalid")).not.toBe("true");
  expect(password.getAttribute("aria-invalid")).toBe("true");
  expect(app.document.activeElement).toBe(password);

  await app.user.clear(password);
  expect(password.getAttribute("aria-invalid")).not.toBe("true");
  await app.user.click(password);
  await app.user.paste("x".repeat(1100));
  await app.user.click(save);
  expect(help()).not.toBe(short);
  expect(password.getAttribute("aria-invalid")).toBe("true");

  await app.user.clear(password);
  await app.user.type(password, "a long enough password");
  await app.user.click(save);
  expect(password.getAttribute("aria-invalid")).not.toBe("true");
  expect(confirmation.getAttribute("aria-invalid")).toBe("true");
  expect(app.document.activeElement).toBe(confirmation);

  await app.user.click(app.screen.getByRole("button", { name: "Cancel" }));
  expect(await saving).toBe(false);
});
