/** Which reader mode the open book is read in: the mounted reader's own choice among the registered ones. */
import { atom, getDefaultStore } from "jotai";
import { causalActor, stampEventCause, type DomainActor } from "@/platform/domain-actor";
import { readerModesAtom } from "./contributions";

const store = getDefaultStore();

/** A mounted reader owns its selection; stale cleanup must not clear a newer book. */
const activeReaderModeAtom = atom<{ value: { owner: object; key: string | null } | null }>(
  stampEventCause({ value: null }),
);
/** Host-only selection envelope, including the cause of clearing a selection. */
export const activeReaderModeSourceAtom = activeReaderModeAtom;
export function setActiveReaderMode(owner: object, key: string | null, origin: DomainActor = "system"): void {
  const current = store.get(activeReaderModeAtom).value;
  if (current?.owner !== owner || current.key !== key)
    store.set(activeReaderModeAtom, stampEventCause({ value: { owner, key } }, causalActor(origin)));
}
export function releaseActiveReaderMode(owner: object, origin: DomainActor = "system"): void {
  if (store.get(activeReaderModeAtom).value?.owner === owner)
    store.set(activeReaderModeAtom, stampEventCause({ value: null }, causalActor(origin)));
}
export const textUnitReaderModeAtom = atom((get) => {
  const selection = get(activeReaderModeAtom).value;
  return (
    get(readerModesAtom).find(
      (mode) => mode.kind === "text-unit-navigator" && (!selection || mode.key === selection.key),
    ) ?? null
  );
});
