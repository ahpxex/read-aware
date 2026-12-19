import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { initI18n } from "../../../i18n";
import { DictionaryEntryBody } from "./DictionaryEntryBody";

test("every prose field of an entry renders its emphasis instead of literal asterisks", async () => {
  await initI18n("en");
  const markup = renderToStaticMarkup(
    <DictionaryEntryBody
      entry={{
        headword: "ennui",
        gist: "a **listless** weariness",
        senses: [{ partOfSpeech: "noun", definition: "*boredom* of the soul", examples: ["the **ennui** of Sundays"] }],
        contextualMeaning: "here, *idle* despair",
        etymology: "from French **ennui**, *annoyance*",
      }}
    />,
  );
  expect(markup).not.toContain("*");
  expect(markup).toContain("<strong>listless</strong>");
  expect(markup).toContain("<em>boredom</em>");
  expect(markup).toContain("<strong>ennui</strong> of Sundays");
  expect(markup).toContain("<em>idle</em>");
  expect(markup).toContain("<em>annoyance</em>");
});
