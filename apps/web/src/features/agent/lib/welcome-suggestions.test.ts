import { expect, test } from "bun:test";
import {
  pickWelcomeGreeting,
  pickWelcomeSuggestions,
  WELCOME_GREETINGS,
  WELCOME_SUGGESTIONS,
} from "./welcome-suggestions";

const themeOf = (key: string) =>
  Object.entries(WELCOME_SUGGESTIONS).find(([, keys]) => (keys as readonly string[]).includes(key))?.[0];

/** A seeded source, so a run is repeatable. */
function seeded(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2 ** 31;
    return state / 2 ** 31;
  };
}

test("each pick draws its prompts from that many different themes", () => {
  for (let seed = 1; seed <= 200; seed++) {
    const picked = pickWelcomeSuggestions(4, seeded(seed));
    expect(picked).toHaveLength(4);
    expect(new Set(picked.map(themeOf)).size).toBe(4);
  }
});

test("over many picks every prompt turns up, so the page does not show the same four", () => {
  const seen = new Set<string>();
  for (let seed = 1; seed <= 500; seed++) for (const key of pickWelcomeSuggestions(4, seeded(seed))) seen.add(key);
  expect([...seen].sort()).toEqual(Object.values(WELCOME_SUGGESTIONS).flat().sort());
});

test("every order of the themes is as likely as any other", () => {
  // One draw for each place left to fill: walk every combination of them once.
  const orders = new Set<string>();
  for (let a = 0; a < 5; a++)
    for (let b = 0; b < 4; b++)
      for (let c = 0; c < 3; c++)
        for (let d = 0; d < 2; d++) {
          const draws = [(a + 0.5) / 5, (b + 0.5) / 4, (c + 0.5) / 3, (d + 0.5) / 2];
          // By theme: a draw the shuffle left over would change the prompt, not the order.
          orders.add(
            pickWelcomeSuggestions(5, () => draws.shift() ?? 0)
              .map(themeOf)
              .join(),
          );
        }
  expect(orders.size).toBe(5 * 4 * 3 * 2);
});

test("the edges of the random source stay in range", () => {
  expect(pickWelcomeSuggestions(4, () => 0)).toHaveLength(4);
  expect(pickWelcomeSuggestions(4, () => 0.999_999)).toHaveLength(4);
  expect(pickWelcomeSuggestions(9, () => 0.5)).toHaveLength(Object.keys(WELCOME_SUGGESTIONS).length);
});

test("every greeting can be drawn, and the edges of the source stay in range", () => {
  const seen = new Set<string>();
  for (let seed = 1; seed <= 200; seed++) seen.add(pickWelcomeGreeting(seeded(seed)));
  expect([...seen].sort()).toEqual([...WELCOME_GREETINGS].sort());
  expect(WELCOME_GREETINGS).toContain(pickWelcomeGreeting(() => 0));
  expect(WELCOME_GREETINGS).toContain(pickWelcomeGreeting(() => 0.999_999));
});
