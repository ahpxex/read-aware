import { useState, type HTMLAttributes, type ReactNode } from "react";
import { cn } from "./lib/cn";

type CollapseProps = Omit<HTMLAttributes<HTMLDivElement>, "children"> & {
  open: boolean;
  children: ReactNode;
  /**
   * Leave the children unmounted until the panel first opens (and mounted
   * afterwards, so closing still animates). For panels that usually stay shut,
   * such as the activity behind every settled chat reply.
   */
  lazy?: boolean;
};

/**
 * The body of a disclosure. Opening and closing glide the panel's height
 * instead of snapping it, so the content below moves smoothly rather than
 * jumping. A closed panel stays in the DOM (that is what lets it animate), so
 * `inert` and `aria-hidden` keep it out of the tab order and the
 * accessibility tree. Content that grows while the panel is open is not
 * animated: it follows its content directly.
 */
export function Collapse({ open, lazy = false, children, className, ...props }: CollapseProps) {
  const [opened, setOpened] = useState(open);
  if (open && !opened) setOpened(true);

  return (
    <div
      {...props}
      aria-hidden={!open}
      inert={!open}
      className={cn(
        "grid transition-[grid-template-rows] duration-200 ease-out motion-reduce:transition-none",
        open ? "grid-rows-[1fr]" : "grid-rows-[0fr]",
        className,
      )}
    >
      <div className="min-h-0 overflow-hidden">{!lazy || opened ? children : null}</div>
    </div>
  );
}
