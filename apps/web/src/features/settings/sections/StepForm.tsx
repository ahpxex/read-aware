/**
 * One question of a connect dialog, as a form: Enter in its field answers it,
 * as pressing its button does. The browser's own bubble stays away
 * (`noValidate`); the step says what is missing under the field.
 */
import type { ReactNode } from "react";

type StepFormProps = {
  onSubmit: () => void;
  className?: string;
  children: ReactNode;
};

export function StepForm({ onSubmit, className, children }: StepFormProps) {
  return (
    <form
      noValidate
      className={className}
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      {children}
    </form>
  );
}
