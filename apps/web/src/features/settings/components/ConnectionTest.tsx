import type { ReactNode, Ref } from "react";
import { Button } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";

type ConnectionTestProps = {
  label: string;
  disabled: boolean;
  onTest: () => void;
  /** What the last test came to. */
  result: { success: boolean; message: string } | null;
  buttonRef?: Ref<HTMLButtonElement>;
  /** Another thing to do with the connection, before the test. */
  children?: ReactNode;
};

/** The foot of a plate that holds a connection: what the test said, and the button that runs it. */
export function ConnectionTest({ label, disabled, onTest, result, buttonRef, children }: ConnectionTestProps) {
  return (
    <div className="flex flex-wrap items-center justify-end gap-x-5 gap-y-2 py-2.25">
      {result && (
        <p
          role={result.success ? "status" : "alert"}
          className={cn(
            "min-w-0 flex-1 basis-52 text-pretty font-sans text-caption [overflow-wrap:anywhere] pointer-coarse:text-label",
            result.success ? "text-fg-muted" : "text-danger",
          )}
        >
          {result.message}
        </p>
      )}
      <div className="flex shrink-0 gap-2">
        {children}
        <Button ref={buttonRef} variant="outline" size="xs" disabled={disabled} onClick={onTest}>
          {label}
        </Button>
      </div>
    </div>
  );
}
