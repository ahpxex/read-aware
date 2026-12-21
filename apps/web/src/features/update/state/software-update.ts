import { atom } from "jotai";
import type { HostUpdatePhase, HostUpdateState } from "@read-aware/core";

export type SoftwareUpdatePhase = HostUpdatePhase;

/**
 * The host's update state as the app's own surfaces read it: the shared
 * snapshot, plus the stable code of the last failure (`update/network`,
 * `update/invalid-release`, `update/restart-failed`, …), so a failure says
 * why and offers a retry only when one can help, and the release the desktop
 * updater installed this session. That release replaced the app on disk and
 * runs after a restart: until then the state rests at `restart-required`, and
 * a check finding it again does not offer it for download. Both stay in the
 * app: the maintenance snapshot other actors observe keeps its own fields.
 */
export type SoftwareUpdateState = HostUpdateState & {
  errorCode: string | null;
  /** Installed this session, waiting for the app to restart into it. */
  installedVersion: string | null;
};

export const softwareUpdateAtom = atom<SoftwareUpdateState>({
  phase: "idle",
  currentVersion: null,
  availableVersion: null,
  progress: null,
  errorStage: null,
  errorCode: null,
  installedVersion: null,
});
