/**
 * The canonical rendering of a DictionaryEntry — extracted from
 * Host-rendered body shared by every plugin surface showing a dictionary entry:
 * the gist, numbered senses with part-of-speech, example quotes, contextual
 * meaning, etymology.
 */
import { Fragment, type ReactNode } from "react";
import type { DictionaryEntrySnapshot } from "@read-aware/core";
import { Body, Caption, Eyebrow, Heading, Stack } from "@read-aware/ui";
import { useTranslation } from "../../../i18n";
import { inlineEmphasisRuns } from "../lib/inline-emphasis";

/** Renders the model's inline emphasis instead of leaving its asterisks on screen. */
function inlineEmphasis(text: string): ReactNode {
  return inlineEmphasisRuns(text).map((run, index) =>
    run.emphasis === "strong" ? (
      <strong key={index}>{run.text}</strong>
    ) : run.emphasis === "em" ? (
      <em key={index}>{run.text}</em>
    ) : (
      <Fragment key={index}>{run.text}</Fragment>
    ),
  );
}

export function DictionaryEntryHeading({ headword, pronunciation }: { headword: string; pronunciation?: string }) {
  return (
    <Stack gap="xs" className="min-w-0">
      <Heading as="h2" size="2xl" className="font-serif leading-tight">
        {headword}
      </Heading>
      {pronunciation && <Caption className="font-mono text-sm text-fg-muted">{pronunciation}</Caption>}
    </Stack>
  );
}

export function DictionaryEntryBody({ entry }: { entry: DictionaryEntrySnapshot }) {
  const { t } = useTranslation("reader");
  return (
    <div className="flex flex-col gap-4">
      {entry.gist && <Body className="font-serif text-base leading-relaxed text-fg">{inlineEmphasis(entry.gist)}</Body>}
      {entry.senses.map((sense, index) => (
        <div key={index} className="flex gap-3">
          <span className="mt-0.5 font-mono text-xs tabular-nums text-fg-subtle">{index + 1}</span>
          <div className="flex flex-col gap-1.5">
            {sense.partOfSpeech && (
              <span className="font-serif text-sm italic text-fg-muted">{sense.partOfSpeech}</span>
            )}
            <Body className="text-sm leading-relaxed text-fg">{inlineEmphasis(sense.definition)}</Body>
            {sense.examples.length > 0 && (
              <ul className="mt-0.5 flex flex-col gap-1">
                {sense.examples.map((example, exampleIndex) => (
                  <li
                    key={exampleIndex}
                    className="border-l-2 border-border pl-2 font-serif text-sm italic leading-relaxed text-fg-muted"
                  >
                    {inlineEmphasis(example)}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      ))}

      {entry.contextualMeaning && (
        <div className="flex flex-col gap-1 rounded-control bg-fill p-3">
          <Eyebrow className="text-fg-subtle">{t("dictionary.contextLabel")}</Eyebrow>
          <Body className="text-sm leading-relaxed text-fg">{inlineEmphasis(entry.contextualMeaning)}</Body>
        </div>
      )}

      {entry.etymology && (
        <div className="flex flex-col gap-1">
          <Eyebrow className="text-fg-subtle">{t("dictionary.etymologyLabel")}</Eyebrow>
          <Body className="text-sm leading-relaxed text-fg-muted">{inlineEmphasis(entry.etymology)}</Body>
        </div>
      )}
    </div>
  );
}
