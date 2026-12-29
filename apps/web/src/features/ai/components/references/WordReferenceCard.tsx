/**
 * A dictionary word card inside an assistant reply — self-contained (the full
 * entry travels with the message, whether it came from the vocabulary or a live
 * lookup) and always fully open: the entry IS the reply, so there is nothing to
 * collapse. Reads like a dictionary entry — headword line with the
 * pronunciation, the gist when the entry has one, senses with quiet indented examples, then hairline-separated
 * context and origin sections.
 */
import { Eyebrow } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import type { ChatWordReference } from "@/features/ai/lib/chat-types";

export function WordReferenceCard({ reference }: { reference: ChatWordReference }) {
  const { t } = useTranslation("ai");
  const entry = reference.entry;
  const numbered = entry.senses.length > 1;

  return (
    <div className="rounded-surface border border-border px-3 py-2.5">
      <div className="flex items-center gap-2">
        <div className="flex min-w-0 flex-1 items-baseline gap-2">
          <span className="font-serif text-base font-medium text-fg">{reference.term}</span>
          {entry.pronunciation && (
            <span className="min-w-0 truncate text-caption text-fg-subtle">{entry.pronunciation}</span>
          )}
        </div>
      </div>

      <div className="mt-1.5 flex flex-col gap-2 text-caption">
        {entry.gist && <p className="font-serif text-sm leading-relaxed text-fg">{entry.gist}</p>}
        {entry.senses.map((sense, index) => (
          <div key={index} className="flex flex-col gap-1">
            <p className="leading-relaxed text-fg">
              {numbered && <span className="text-fg-subtle">{index + 1}&ensp;</span>}
              {sense.partOfSpeech && <span className="font-serif italic text-fg-muted">{sense.partOfSpeech} · </span>}
              {sense.definition}
            </p>
            {sense.examples.map((example, exampleIndex) => (
              <p key={exampleIndex} className="pl-3 font-serif italic leading-relaxed text-fg-subtle">
                {example}
              </p>
            ))}
          </div>
        ))}
        {entry.contextualMeaning && (
          <div className="flex flex-col gap-0.5 border-t border-border pt-2">
            <Eyebrow className="text-fg-subtle">{t("agent.vocabulary.contextLabel")}</Eyebrow>
            <p className="leading-relaxed text-fg">{entry.contextualMeaning}</p>
          </div>
        )}
        {entry.etymology && (
          <div className="flex flex-col gap-0.5 border-t border-border pt-2">
            <Eyebrow className="text-fg-subtle">{t("agent.vocabulary.etymologyLabel")}</Eyebrow>
            <p className="leading-relaxed text-fg-muted">{entry.etymology}</p>
          </div>
        )}
      </div>
    </div>
  );
}
