/**
 * What an empty Agent conversation shows: a serif heading and a line on what
 * the page is for (one of several pairs), a few ways in (a different mix each
 * conversation), and the keys for the page's own controls, all in the
 * interface language. A way in fills the composer (never sends), so it can
 * be edited first.
 */
import type { ReactNode } from "react";
import { EmptyState, Kbd } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import type { WelcomeGreetingKey, WelcomeSuggestionKey } from "../lib/welcome-suggestions";

export type AgentWelcomeProps = {
  greeting: WelcomeGreetingKey;
  /** The ways in to offer. */
  suggestions: WelcomeSuggestionKey[];
  /** Put a prompt in the composer. */
  onSuggest: (prompt: string) => void;
  /** The live keys of the search (here: the thread palette) and new-conversation shortcuts; null on a phone, which has no keys for them. */
  shortcuts: { search: string[]; newConversation: string[] } | null;
  /** What plugins have on the page, under the ways in. */
  sections?: ReactNode;
};

export function AgentWelcome({ greeting, suggestions, onSuggest, shortcuts, sections }: AgentWelcomeProps) {
  const { t } = useTranslation("ai");
  return (
    <EmptyState
      className="w-full max-w-xl py-0"
      size="display"
      title={t(`agent.welcome.greetings.${greeting}.title`)}
      description={t(`agent.welcome.greetings.${greeting}.description`)}
      action={
        <div className="flex w-full flex-col items-center gap-5">
          <ul className="grid w-full grid-cols-1 gap-2 sm:grid-cols-2">
            {suggestions.map((key) => {
              const prompt = t(`agent.welcome.suggestions.${key}`);
              return (
                <li key={key}>
                  {/* oxlint-disable-next-line react/forbid-elements -- a prompt card: wraps two lines, unlike Button's fixed height */}
                  <button
                    type="button"
                    onClick={() => onSuggest(prompt)}
                    className="flex h-full w-full items-start rounded-control border border-border px-3 py-2.5 text-left font-sans text-sm text-fg-muted transition-colors hover:bg-fg/5 hover:text-fg focus-ring"
                  >
                    {prompt}
                  </button>
                </li>
              );
            })}
          </ul>
          {shortcuts && (
            <p className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 font-sans text-caption text-fg-subtle">
              <Hint keys={shortcuts.search}>{t("agent.threads.search")}</Hint>
              <Hint keys={shortcuts.newConversation}>{t("agent.threads.new")}</Hint>
            </p>
          )}
          {sections}
        </div>
      }
    />
  );
}

function Hint({ keys, children }: { keys: string[]; children: ReactNode }) {
  return (
    <span className="flex items-center gap-1.5">
      <span className="flex items-center gap-0.5">
        {keys.map((key, index) => (
          <Kbd key={index}>{key}</Kbd>
        ))}
      </span>
      {children}
    </span>
  );
}
