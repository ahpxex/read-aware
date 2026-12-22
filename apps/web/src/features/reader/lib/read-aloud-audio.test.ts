/**
 * Playing a voice provider's audio, over an `AudioContext` the test answers
 * for: the only part of Web Audio the player uses, since nothing here can
 * make a sound. What is checked is what the reading is told and when.
 */
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { eventually } from "@tests/helpers/eventually";
import { playAudioBytes } from "./read-aloud-audio";

type Source = { buffer: unknown; started: boolean; stopped: boolean; connected: boolean; onended: (() => void) | null };
/** What the context answers next, and the sources it handed out. */
const audio = {
  decode: (): Promise<unknown> => Promise.resolve("decoded"),
  state: "running",
  sources: [] as Source[],
};
class TestAudioContext {
  destination = {};
  get state() {
    return audio.state;
  }
  decodeAudioData = () => audio.decode();
  resume = () => Promise.resolve();
  createBufferSource() {
    const source: Source & Record<string, unknown> = {
      buffer: null,
      started: false,
      stopped: false,
      connected: false,
      onended: null,
      connect: () => (source.connected = true),
      disconnect: () => (source.connected = false),
      start: () => (source.started = true),
      stop: () => {
        source.stopped = true;
        // Stopping a source ends it, as in the browser.
        source.onended?.();
      },
    };
    audio.sources.push(source);
    return source;
  }
}
const saved = Object.getOwnPropertyDescriptor(globalThis, "AudioContext");
beforeAll(() => {
  Object.defineProperty(globalThis, "AudioContext", { configurable: true, value: TestAudioContext });
});
afterAll(() => {
  if (saved) Object.defineProperty(globalThis, "AudioContext", saved);
  else Reflect.deleteProperty(globalThis, "AudioContext");
});
beforeEach(() => {
  audio.decode = () => Promise.resolve("decoded");
  audio.state = "running";
  audio.sources = [];
});

function play() {
  const told: unknown[] = [];
  const handle = playAudioBytes(new ArrayBuffer(8), {
    onStart: () => told.push("start"),
    onEnd: () => told.push("end"),
    onError: (error) => told.push(error),
  });
  return { told, handle };
}
/** Everything already settled has been told. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

test("the audio plays, and its end is told once it has played out", async () => {
  const { told } = play();
  await eventually(() => expect(told).toEqual(["start"]));
  const [source] = audio.sources;
  expect(source).toMatchObject({ buffer: "decoded", started: true, connected: true });
  source!.onended!();
  expect(told).toEqual(["start", "end"]);
  expect(source!.connected).toBe(false);
});

test("audio that cannot be decoded, or a device that will not play it, is an error", async () => {
  const broken = new Error("not audio");
  audio.decode = () => Promise.reject(broken);
  const undecodable = play();
  await eventually(() => expect(undecodable.told).toEqual([broken]));
  audio.decode = () => Promise.resolve("decoded");
  audio.state = "suspended";
  const silent = play();
  await eventually(() => expect(silent.told).toEqual([expect.any(Error)]));
  expect(audio.sources).toEqual([]);
});

test("audio cancelled while it plays stops, and its end is not told", async () => {
  const { told, handle } = play();
  await eventually(() => expect(told).toEqual(["start"]));
  handle.cancel();
  expect(audio.sources[0]).toMatchObject({ stopped: true, connected: false });
  expect(told).toEqual(["start"]);
});

test("audio cancelled before it is decoded never plays, and tells nothing, not even a failure", async () => {
  const decoding = Promise.withResolvers<unknown>();
  audio.decode = () => decoding.promise;
  const late = play();
  late.handle.cancel();
  decoding.resolve("decoded");
  await settled();
  expect(late.told).toEqual([]);
  expect(audio.sources).toEqual([]);

  const failing = Promise.withResolvers<unknown>();
  audio.decode = () => failing.promise;
  const failed = play();
  failed.handle.cancel();
  failing.reject(new Error("not audio"));
  await settled();
  expect(failed.told).toEqual([]);
});
