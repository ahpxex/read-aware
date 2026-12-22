/** The secret a sync connection asks for: how short is too short, what is wrong with a recovery key, and nothing typed lingering. */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import { initI18n } from "@/i18n";
import { encodeRecoveryKey } from "@/platform/sync/recovery-key";
import { installDom, type TestDom } from "@read-aware/ui/testing";
import { useConnectSecret } from "./useConnectSecret";
import { NoAccountKeysError, WrongPassphraseError, WrongRecoveryKeyError } from "./useSyncConnection";

let dom: TestDom;
let secret: ReturnType<typeof useConnectSecret>;
beforeEach(async () => {
  dom = installDom();
  await initI18n("en");
});
afterEach(() => dom.cleanup());

const messages = { wrongPassphrase: "Wrong passphrase", wrongRecoveryKey: "Wrong key", noAccountKeys: "No keys" };
async function show(given: Parameters<typeof useConnectSecret>[0] = messages) {
  function Field() {
    secret = useConnectSecret(given);
    return null;
  }
  await dom.render(<Field />);
}
const type = (value: string) => act(async () => secret.setValue(value));
const read = async () => {
  let result: ReturnType<typeof secret.read> = null;
  await act(async () => {
    result = secret.read();
  });
  return result as ReturnType<typeof secret.read>;
};

test("a passphrase takes eight characters; seven are refused until the next key", async () => {
  await show();
  await type("1234567");
  expect(await read()).toBeNull();
  expect(secret.error).toBe("Use at least 8 characters.");
  await type("12345678");
  expect(secret.error).toBeNull();
  expect(await read()).toEqual({ kind: "passphrase", passphrase: "12345678" });
  expect(secret.error).toBeNull();
});

test("a recovery key is read however it is grouped, and a wrong one says what is wrong with it", async () => {
  await show();
  await act(async () => secret.switchMode("recoveryKey"));
  const key = encodeRecoveryKey(new Uint8Array(32).fill(7));
  await type(key);
  expect(await read()).toEqual({ kind: "recoveryKey", masterKey: new Uint8Array(32).fill(7) });
  await type(key.slice(0, -4));
  expect(await read()).toBeNull();
  expect(secret.error).toContain("That isn't a whole recovery key.");
  const last = key.at(-1)!;
  await type(key.slice(0, -1) + (last === "2" ? "3" : "2"));
  expect(await read()).toBeNull();
  expect(secret.error).toContain("There's a typo in this recovery key.");
});

test("a refused secret shows the connection's own words, and an emptied account asks for a passphrase to set", async () => {
  await show();
  const refuse = async (failure: unknown) => {
    let shown = false;
    await act(async () => {
      shown = secret.refuse(failure);
    });
    return shown;
  };
  expect(await refuse(new WrongPassphraseError())).toBe(true);
  expect(secret.error).toBe("Wrong passphrase");
  await act(async () => secret.switchMode("recoveryKey"));
  expect(secret.error).toBeNull();
  await type("typed");
  expect(await refuse(new WrongRecoveryKeyError())).toBe(true);
  expect([secret.error, secret.value]).toEqual(["Wrong key", "typed"]);
  expect(await refuse(new NoAccountKeysError())).toBe(true);
  expect([secret.mode, secret.value, secret.error]).toEqual(["passphrase", "", "No keys"]);
  expect(await refuse(new Error("offline"))).toBe(false);
  expect(secret.error).toBe("No keys");
});

test("switching between passphrase and key, or starting over, forgets what was typed", async () => {
  await show();
  await type("a secret phrase");
  await act(async () => secret.switchMode("recoveryKey"));
  expect([secret.mode, secret.value]).toEqual(["recoveryKey", ""]);
  await type("half a key");
  await act(async () => secret.reset());
  expect([secret.mode, secret.value, secret.error]).toEqual(["passphrase", "", null]);
});
