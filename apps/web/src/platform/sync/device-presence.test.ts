import { describe, expect, test } from "bun:test";
import type { AccountDevice, DeviceLabel } from "@read-aware/core";
import { createDevicePresence, DEVICE_LABEL_KV_KEY, DEVICES_MOMENT_KV_KEY } from "./device-presence";
import { RelayError } from "./relay-client";

const MAC: DeviceLabel = { name: "Ada's MacBook Pro", platform: "macos" };

function device(id: string, current = false): AccountDevice {
  return {
    id,
    name: null,
    platform: "ios",
    createdAt: "2026-12-01T00:00:00.000Z",
    lastSeenAt: "2026-12-01T00:00:00.000Z",
    current,
  };
}

function memoryKv(entries: Record<string, string> = {}) {
  const store = new Map(Object.entries(entries));
  return {
    store,
    getItem: (key: string) => store.get(key) ?? null,
    setItemAsync: async (key: string, value: string) => {
      store.set(key, value);
    },
    removeItemAsync: async (key: string) => {
      store.delete(key);
    },
  };
}

function harness(
  options: {
    kv?: Record<string, string>;
    label?: DeviceLabel;
    devices?: () => Promise<AccountDevice[]>;
    labelFails?: unknown;
  } = {},
) {
  const kv = memoryKv(options.kv);
  const labelled: DeviceLabel[] = [];
  const listed: number[] = [];
  const announced: number[] = [];
  const presence = createDevicePresence(
    () => ({
      async labelCurrentDevice(label) {
        if (options.labelFails) throw options.labelFails;
        labelled.push(label);
        return { ...device("self", true), ...label };
      },
      async listDevices() {
        listed.push(1);
        return (options.devices ?? (async () => [device("a", true), device("b")]))();
      },
    }),
    {
      kv,
      label: async () => options.label ?? MAC,
      announce: (count) => announced.push(count),
    },
  );
  return { presence, kv, labelled, listed, announced };
}

describe("this device's label in the account's list", () => {
  test("is sent once when the relay has not confirmed it, then remembered", async () => {
    const { presence, kv, labelled } = harness();
    await presence.afterRelayCycle("system");
    await presence.afterRelayCycle("system");
    expect(labelled).toEqual([MAC]);
    expect(JSON.parse(kv.store.get(DEVICE_LABEL_KV_KEY)!)).toEqual(MAC);
  });

  test("costs no request while unchanged, and is sent again once the computer is renamed", async () => {
    const unchanged = harness({ kv: { [DEVICE_LABEL_KV_KEY]: JSON.stringify(MAC) } });
    await unchanged.presence.afterRelayCycle("system");
    expect(unchanged.labelled).toEqual([]);

    const renamed: DeviceLabel = { name: "Study Mac", platform: "macos" };
    const next = harness({ kv: { [DEVICE_LABEL_KV_KEY]: JSON.stringify(MAC) }, label: renamed });
    await next.presence.afterRelayCycle("system");
    expect(next.labelled).toEqual([renamed]);
  });

  test("a relay without device lists, or a failed request, leaves nothing remembered", async () => {
    for (const failure of [new RelayError(404, "no such route"), new TypeError("offline")]) {
      const { presence, kv } = harness({ labelFails: failure });
      await presence.afterRelayCycle("system");
      expect(kv.store.has(DEVICE_LABEL_KV_KEY)).toBe(false);
    }
  });
});

describe("the library-on-N-devices moment", () => {
  test("is announced once after a connect, counting the account's devices", async () => {
    const { presence, kv, announced } = harness({
      kv: { [DEVICES_MOMENT_KV_KEY]: "acct" },
      devices: async () => [device("a", true), device("b"), device("c")],
    });
    await presence.afterRelayCycle("system");
    await presence.afterRelayCycle("system");
    expect(announced).toEqual([3]);
    expect(kv.store.has(DEVICES_MOMENT_KV_KEY)).toBe(false);
  });

  test("is never announced on routine cycles", async () => {
    const { presence, announced, listed } = harness();
    await presence.afterRelayCycle("system");
    expect(announced).toEqual([]);
    expect(listed).toEqual([]);
  });

  test("a first device has nobody to share with yet", async () => {
    const { presence, announced } = harness({
      kv: { [DEVICES_MOMENT_KV_KEY]: "acct" },
      devices: async () => [device("a", true)],
    });
    await presence.afterRelayCycle("system");
    expect(announced).toEqual([]);
  });

  test("an unreadable list skips the moment rather than retrying it", async () => {
    const { presence, kv, announced, listed } = harness({
      kv: { [DEVICES_MOMENT_KV_KEY]: "acct" },
      devices: async () => {
        throw new RelayError(503, "unavailable");
      },
    });
    await presence.afterRelayCycle("system");
    await presence.afterRelayCycle("system");
    expect(announced).toEqual([]);
    expect(listed).toEqual([1]);
    expect(kv.store.has(DEVICES_MOMENT_KV_KEY)).toBe(false);
  });
});
