import { forwardRef, useState, type ComponentPropsWithoutRef, type Ref } from "react";
import { cn } from "./lib/cn";
import { useKeyboardScrollable } from "./lib/useKeyboardScrollable";

type ScrollableNodeProps = Omit<ComponentPropsWithoutRef<"div">, "children"> & {
  ref?: Ref<HTMLDivElement>;
};

type ScrollAreaProps = ComponentPropsWithoutRef<"div"> & {
  scrollableNodeProps?: ScrollableNodeProps;
};

function assignRef<T>(ref: Ref<T> | undefined, value: T) {
  if (typeof ref === "function") {
    ref(value);
    return;
  }

  if (ref) {
    ref.current = value;
  }
}

/**
 * A scrolling region. While it overflows and its content has no tab stops of
 * its own (text, a chart), it is one itself, so the keyboard can scroll it
 * (`useKeyboardScrollable`); a name (`aria-label`, `aria-labelledby`) makes it
 * a named region for assistive technology.
 */
export const ScrollArea = forwardRef<HTMLDivElement, ScrollAreaProps>(function ScrollArea(
  { className, children, scrollableNodeProps, ...props },
  ref,
) {
  const { className: scrollableClassName, ref: scrollableRef, ...scrollableProps } = scrollableNodeProps ?? {};
  const [node, setNode] = useState<HTMLDivElement | null>(null);
  const keyboardScrollable = useKeyboardScrollable(node);
  const named = Boolean(props["aria-label"] || props["aria-labelledby"]);

  return (
    <div
      ref={(next) => {
        setNode(next);
        assignRef(ref, next);
        assignRef(scrollableRef, next);
      }}
      role={named ? "region" : undefined}
      tabIndex={keyboardScrollable ? 0 : undefined}
      className={cn(
        "ra-scrollarea overflow-auto focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-fg",
        className,
        scrollableClassName,
      )}
      {...props}
      {...scrollableProps}
    >
      {children}
    </div>
  );
});

ScrollArea.displayName = "ScrollArea";
