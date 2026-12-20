import { expect, test } from "bun:test";
import { recoveryKitFilename, recoveryKitText } from "./recovery-kit-file";

const copy = {
  title: "ReadAware recovery kit",
  accountLine: (account: string) => `Account: ${account}`,
  keyLine: (key: string) => `Recovery key: ${key}`,
  dateLine: (date: string) => `Saved on: ${date}`,
  instructions: ["Use this if you forget your passphrase.", "Keep it somewhere safe."],
};
const KEY = "1ABCD-EFGHJ-KMNPQ-RSTVW-XYZ01-23456-789AB-CDEFG-HJKMN-PQRST-VWX00";

test("the kit lists the account, the key and the day, then what to do with it", () => {
  expect(recoveryKitText(copy, { account: "reader@example.com", recoveryKey: KEY, date: "December 20, 2026" })).toBe(
    [
      "ReadAware recovery kit",
      "",
      "Account: reader@example.com",
      `Recovery key: ${KEY}`,
      "Saved on: December 20, 2026",
      "",
      "Use this if you forget your passphrase.",
      "",
      "Keep it somewhere safe.",
      "",
    ].join("\n"),
  );
});

test("an account not known yet leaves its line out rather than printing a placeholder", () => {
  const text = recoveryKitText(copy, { account: null, recoveryKey: KEY, date: "20 Dec 2026" });
  expect(text).not.toContain("Account");
  expect(text).toContain(`Recovery key: ${KEY}\n`);
});

test("the file is named for the local day it was saved", () => {
  expect(recoveryKitFilename(new Date(2026, 0, 5, 23, 59))).toBe("readaware-recovery-kit-2026-01-05.txt");
});
