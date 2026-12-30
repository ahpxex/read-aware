import { InlineError } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import type { useLocalApi } from "../hooks/useLocalApi";

/** Why the local API's status is unknown, or why it is not serving. */
export function LocalApiFailure({ state }: { state: ReturnType<typeof useLocalApi> }) {
  const { t } = useTranslation("settings");
  if (!state.failure) return null;
  return (
    <InlineError
      compact
      // Reading the status again is offered only while it is unknown,
      // and only when asking again can honestly help.
      onRetry={!state.status && state.failure.retryable ? () => void state.refresh() : undefined}
      retryLabel={t("localApi.refresh")}
    >
      {state.failure.body}
    </InlineError>
  );
}
