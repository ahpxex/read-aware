import { atom } from "jotai";
import type { HostUpdatePhase, HostUpdateState } from "@read-aware/core";

export type SoftwareUpdatePhase = HostUpdatePhase;

/**
 * The host's update state as the app's own surfaces read it: the shared
 * snapshot, plus the stable code of the last failure (`update/network`,
 * `update/invalid-release`, …), so a failed check or install says why and
 * offers a retry only when one can help. The code stays in the app: the
 * maintenance snapshot other actors observe keeps its own fields.
 */
export type SoftwareUpdateState = HostUpdateState & { errorCode: string | null };

export const softwareUpdateAtom = atom<SoftwareUpdateState>({
  phase: "idle",
  currentVersion: null,
  availableVersion: null,
  progress: null,
  errorStage: null,
  errorCode: null,
});
