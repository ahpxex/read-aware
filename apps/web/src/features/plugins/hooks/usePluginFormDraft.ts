import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { useReactiveSetting } from "@/hooks/useReactiveSetting";
import type { PluginFormValues, PluginFormView } from "../lib/plugin-types";
import { PluginFormDraft, type PluginFormDrafts } from "../lib/plugin-form-drafts";
import { pluginFormErrors } from "../lib/plugin-form-validation";
import type { PluginResultRunner } from "../components/plugin-view-types";

export const PluginFormDraftContext = createContext<PluginFormDrafts | null>(null);

/**
 * True while the host cannot store this form's values — its plugin's data is
 * being updated. Controls render disabled and write-through waits: edits made
 * just before stay in the draft and are saved once the form is writable again.
 */
export const PluginFormLockContext = createContext(false);

export function usePluginFormDraft(view: PluginFormView, onResult: PluginResultRunner) {
  const owner = useContext(PluginFormDraftContext);
  const locked = useContext(PluginFormLockContext);
  const [local] = useState(() => (owner ? null : new PluginFormDraft(view.fields)));
  const draft = owner ? owner.get(view) : local;
  if (!draft) throw Error("Plugin form is not owned by its navigation frame");
  const values = useSyncExternalStore(draft.subscribe, draft.getSnapshot, draft.getSnapshot);
  const [validation, setValidation] = useState<{ values: PluginFormValues; errors: Record<string, string> } | null>(
    null,
  );
  const [saveRevision, setSaveRevision] = useState(0);
  const reactive = view.submitMode === "change";
  useLayoutEffect(() => {
    if (!owner) local?.reconcile(view.fields);
  }, [owner, local, view]);
  useEffect(() => {
    setValidation((current) => {
      if (!current) return current;
      const remaining = Object.entries(current.errors).filter(([id]) =>
        view.fields.some(
          (field) =>
            field.id === id &&
            (field.kind === "secret" || (Object.hasOwn(values, id) && Object.is(values[id], current.values[id]))),
        ),
      );
      return remaining.length === Object.keys(current.errors).length
        ? current
        : { values: current.values, errors: Object.fromEntries(remaining) };
    });
  }, [values, view.fields]);
  const errors = Object.fromEntries(
    Object.entries(validation?.errors ?? {}).filter(([id]) =>
      view.fields.some(
        (field) =>
          field.id === id &&
          (field.kind === "secret" || (Object.hasOwn(values, id) && Object.is(values[id], validation?.values[id]))),
      ),
    ),
  );
  const { flush } = useReactiveSetting({
    value: values,
    revision: saveRevision,
    enabled: reactive && !locked,
    persist: (next) => {
      // Declared constraints hold before the plugin sees a value: a write-
      // through form shows the error and writes nothing until it is fixed.
      const invalid = pluginFormErrors(view.fields, next);
      setValidation(invalid && { values: next, errors: invalid });
      if (invalid) return;
      void onResult(() => view.onSubmit({ ...next }), { background: true }).then((result) => {
        if (result?.fieldErrors && draft.getSnapshot() === next)
          setValidation({ values: next, errors: result.fieldErrors });
      });
    },
  });
  // The frame writes a pending edit before it runs an action or is left, while
  // it is still the page the edit belongs to: an unmount flush comes too late.
  useEffect(() => (reactive ? draft.onFlush(flush) : undefined), [draft, flush, reactive]);
  // Edits held by a lock are written the moment it lifts, by the view the host
  // built after it — Connect, enabled in the same commit, then opens on them.
  const wasLocked = useRef(locked);
  useLayoutEffect(() => {
    if (wasLocked.current && !locked) flush();
    wasLocked.current = locked;
  }, [locked, flush]);
  const updateValue = (id: string, value: PluginFormValues[string]) => {
    draft.update(id, value);
    setValidation((current) => {
      if (!current || !Object.hasOwn(current.errors, id)) return current;
      const errors = { ...current.errors };
      delete errors[id];
      return { ...current, errors };
    });
    if (reactive) setSaveRevision((revision) => revision + 1);
  };
  const submit = () => {
    if (locked) return;
    if (reactive) {
      flush();
      return;
    }
    const next = draft.getSnapshot();
    const invalid = pluginFormErrors(view.fields, next);
    setValidation(invalid && { values: next, errors: invalid });
    if (invalid) return;
    void onResult(() => view.onSubmit({ ...next })).then((result) => {
      if (result?.fieldErrors && draft.getSnapshot() === next)
        setValidation({ values: next, errors: result.fieldErrors });
    });
  };
  return { values, errors, updateValue, submit, flush, reactive, locked };
}
