import type { App } from "@ahpx/understudy";

/**
 * Replaces the webview's speech synthesis with a silent recorder, so read
 * aloud can never fall back to the system voice audibly during a test. It
 * returns the texts the app asked the system voice to speak. Linux's webview
 * has no speech synthesis at all, so there is nothing to silence there.
 */
export async function silenceSystemVoice(app: App): Promise<() => Promise<string[]>> {
  await app.evaluate(() => {
    const spoken: string[] = [];
    (window as unknown as { __understudySpoken: string[] }).__understudySpoken = spoken;
    if (!("speechSynthesis" in window)) return;
    window.speechSynthesis.speak = (utterance) => {
      spoken.push(utterance.text);
      setTimeout(() => {
        utterance.onstart?.(new SpeechSynthesisEvent("start", { utterance }));
        utterance.onend?.(new SpeechSynthesisEvent("end", { utterance }));
      }, 10);
    };
    window.speechSynthesis.cancel = () => {};
  });
  return () => app.evaluate(() => (window as unknown as { __understudySpoken: string[] }).__understudySpoken);
}
