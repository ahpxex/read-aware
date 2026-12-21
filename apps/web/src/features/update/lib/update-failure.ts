/**
 * What a failed update check or install says, from its stable code: the
 * updater's own failures (`update/network`, `update/invalid-release`, …) in
 * their localized words, with whether trying again can help. A failure
 * without an updater code (a lost IPC answer, an unknown error) has no reason
 * worth naming: the surface says only that the update failed, and checking
 * again is the honest next step.
 */
import { describeErrorCode } from "@/i18n/describe-error";

export type UpdateFailure = {
  /** The reason, localized; null when the failure has none to name. */
  reason: string | null;
  /** Whether checking or installing again can help. */
  retryable: boolean;
};

export function describeUpdateFailure(code: string | null): UpdateFailure {
  const described = code?.startsWith("update/") ? describeErrorCode(code) : null;
  return described ? { reason: described.body, retryable: described.retryable } : { reason: null, retryable: true };
}
