import { expect, test } from "bun:test";
import {
  DEVICE_NAME_MAX_LENGTH,
  DEVICE_PLATFORMS,
  isDevicePlatform,
  isRelayErrorCode,
  normalizeDeviceName,
} from "./sync";

test("a device name keeps the joiners that shape its characters, and only those", () => {
  const shaped = ["👨‍👩‍👧's iPad", "葛\u{e0100}城", "❤️‍🔥 laptop", "می‌خواهم", "❤️"];
  for (const name of shaped) expect(normalizeDeviceName(name)).toBe(name);
  expect(normalizeDeviceName("\u200dMac\u200d \u200cmini\u200c")).toBe("Mac mini");
  expect(normalizeDeviceName("Mac\u200d\u200d\u200dmini")).toBe("Mac\u200dmini");
  for (const nothing of ["\u200d", "\u200c\ufe0f", " \u200d \ufe0f "]) expect(normalizeDeviceName(nothing)).toBeNull();
});

test("a device name is what a reader can see of it", () => {
  expect(normalizeDeviceName("  Ann's\tMac\n mini ")).toBe("Ann's Mac mini");
  expect(normalizeDeviceName("Tab\u200blet\u202e")).toBe("Tablet");
  for (const nothing of ["", "   ", "\u200b\u0000", " \u2060 "]) expect(normalizeDeviceName(nothing)).toBeNull();
});

test("a long name keeps its first 64 characters as a reader counts them", () => {
  expect(DEVICE_NAME_MAX_LENGTH).toBe(64);
  // A toned hand, a flag and an accented letter: several code points, one character each.
  for (const character of ["x", "👍🏽", "🇫🇷", "e\u0301"]) {
    expect(normalizeDeviceName(character.repeat(63))).toBe(character.repeat(63));
    expect(normalizeDeviceName(character.repeat(64))).toBe(character.repeat(64));
    expect(normalizeDeviceName(character.repeat(65))).toBe(character.repeat(64));
  }
  expect(normalizeDeviceName(`${"x".repeat(63)} and more`)).toBe("x".repeat(63));
});

test("a platform or a relay error code is one of the names the protocol has", () => {
  for (const platform of DEVICE_PLATFORMS) expect(isDevicePlatform(platform)).toBe(true);
  for (const junk of ["", "beos", null, 0, ["macos"]]) expect(isDevicePlatform(junk)).toBe(false);
  expect(isRelayErrorCode("relay/record-quota-exceeded")).toBe(true);
  for (const junk of ["relay/made-up", "", null, ["relay/record-quota-exceeded"]])
    expect(isRelayErrorCode(junk)).toBe(false);
});
