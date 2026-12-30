import { useEffect, useRef, useState } from "react";
import { useAtomValue } from "jotai";
import { useToast } from "@read-aware/ui";
import { createSettingsDomain } from "@/domain/settings/domain";
import { generalSettingsAtom } from "@/state/ui";
import { describeError } from "@/i18n/describe-error";
import { desktopStartup } from "@/platform/desktop-startup";
import { onLocalKVCommit } from "@/platform/local-store";
import { createLogger } from "@/platform/logger";
import { GENERAL_SETTINGS_KEY, type GeneralSettings } from "../lib/general-settings";

type StartupState =
  | { status: "loading" }
  | { status: "ready"; enabled: boolean }
  /** Mobile and browser shells have no startup registration to fail on. */
  | { status: "unsupported" }
  | { status: "failed"; error: unknown };
const domain = createSettingsDomain("user");
const log = createLogger("general-settings");

/** This device's general settings and how one is saved. `onSaved` hears every attempt end, a failed one too. */
export function useGeneralPreferences(onSaved?: () => void) {
  const settings = useAtomValue(generalSettingsAtom);
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  const active = useRef(false);
  const lifetime = useRef<AbortController | null>(null);

  // The panel's own lifetime, apart from what `onSaved` starts over after every
  // save: a switch pressed at that moment must still be saved.
  useEffect(() => {
    const owner = new AbortController();
    lifetime.current = owner;
    return () => owner.abort();
  }, []);

  const update = async <K extends keyof GeneralSettings>(key: K, value: GeneralSettings[K]) => {
    const owner = lifetime.current;
    if (active.current || !owner || owner.signal.aborted) return;
    active.current = true;
    setBusy(true);
    try {
      await domain.commands.update([{ path: `general.${key}`, value }], owner.signal);
    } catch (error) {
      log.error(`Saving general setting ${key} failed`, error);
      if (!owner.signal.aborted) {
        const failure = describeError(error);
        toast({ variant: "destructive", description: failure.body });
      }
    } finally {
      active.current = false;
      if (!owner.signal.aborted) {
        setBusy(false);
        onSaved?.();
      }
    }
  };
  return { settings, busy, update };
}

/** The general settings, with the startup registration, which the system holds and not the app. */
export function useGeneralSettings() {
  const [startup, setStartup] = useState<StartupState>({ status: "loading" });
  const [revision, setRevision] = useState(0);
  const readAgain = () => setRevision((value) => value + 1);
  const { settings, busy, update } = useGeneralPreferences(readAgain);

  useEffect(() => {
    let stopped = false;
    let request = 0;
    const refresh = async () => {
      const current = ++request;
      setStartup({ status: "loading" });
      try {
        if (!desktopStartup.supported()) {
          if (!stopped && current === request) setStartup({ status: "unsupported" });
          return;
        }
        const result = await domain.queries.read("general.launchAtStartup");
        if (!stopped && current === request) setStartup({ status: "ready", enabled: result.value === true });
      } catch (error) {
        if (stopped || current !== request) return;
        log.error("Reading startup registration failed", error);
        setStartup({ status: "failed", error });
      }
    };
    const onFocus = () => {
      void refresh();
    };
    const unsubscribe = onLocalKVCommit((commit) => {
      if (commit.entries.some((entry) => entry.key === GENERAL_SETTINGS_KEY)) void refresh();
    });
    window.addEventListener("focus", onFocus);
    void refresh();
    return () => {
      stopped = true;
      unsubscribe();
      window.removeEventListener("focus", onFocus);
    };
  }, [revision]);

  return {
    settings,
    startup,
    busy,
    update,
    retry: () => {
      if (!busy) readAgain();
    },
  };
}
