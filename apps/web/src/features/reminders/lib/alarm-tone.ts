/**
 * The desktop alarm's sound: a soft two-note chime, looped by Web Audio until
 * stopped. Synthesized, so there is no media file for the CSP or the bundle,
 * and the loop needs no timers (which an occluded webview would suspend).
 */
import { createLogger } from "../../../platform/logger";

const log = createLogger("reminders");

/** One period: two short notes, then a rest. */
const PERIOD_SECONDS = 1.6;
const NOTES = [
  { at: 0, frequency: 880, length: 0.32 },
  { at: 0.4, frequency: 660, length: 0.42 },
];
/** An alarm nobody answers falls silent after this long; its notification stays. */
const RING_LIMIT_MS = 5 * 60_000;

function chime(context: BaseAudioContext): AudioBuffer {
  const rate = context.sampleRate;
  const buffer = context.createBuffer(1, Math.round(PERIOD_SECONDS * rate), rate);
  const samples = buffer.getChannelData(0);
  for (const note of NOTES) {
    const start = Math.round(note.at * rate);
    const length = Math.round(note.length * rate);
    for (let index = 0; index < length; index++) {
      const t = index / rate;
      // A quick attack and an exponential decay: a bell, not a buzzer.
      const envelope = Math.min(1, t / 0.01) * Math.exp(-t * 7);
      samples[start + index] += 0.28 * envelope * Math.sin(2 * Math.PI * note.frequency * t);
    }
  }
  return buffer;
}

export type AlarmTone = { stop: () => void };

export function startAlarmTone(): AlarmTone {
  let stopped = false;
  let context: AudioContext | null = null;
  let source: AudioBufferSourceNode | null = null;
  const release = () => {
    source?.stop();
    source?.disconnect();
    void context?.close().catch((error) => log.warn("Closing the alarm's audio failed", error));
  };
  const limit = window.setTimeout(() => {
    stopped = true;
    release();
  }, RING_LIMIT_MS);
  try {
    context = new AudioContext();
    source = context.createBufferSource();
    source.buffer = chime(context);
    source.loop = true;
    source.connect(context.destination);
    source.start();
    void context
      .resume()
      .catch((error) => log.warn("The alarm's sound could not start; its notification still rang", error));
  } catch (error) {
    log.warn("The alarm's sound could not start; its notification still rang", error);
  }
  return {
    stop() {
      if (stopped) return;
      stopped = true;
      window.clearTimeout(limit);
      release();
    },
  };
}
