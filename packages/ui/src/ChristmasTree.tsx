import { TreeEvergreen } from "@phosphor-icons/react";
import { IconButton } from "./IconButton";
import { cn } from "./lib/cn";

type ChristmasTreeProps = {
  /** What pressing it does, for a screen reader ("Let it snow"). */
  label: string;
  onPress: () => void;
  className?: string;
};

/**
 * The tree beside the number of a release made at Christmas. Pressing it lets
 * it snow (`Snowfall`); where motion is reduced nothing would fall, so there
 * it is only a tree.
 */
export function ChristmasTree({ label, onPress, className }: ChristmasTreeProps) {
  const tree = <TreeEvergreen size={18} weight="regular" aria-hidden="true" />;
  return (
    <span className={cn("inline-flex align-middle", className)}>
      <IconButton size="sm" icon={tree} label={label} onClick={onPress} className="motion-reduce:hidden" />
      <span className="hidden h-7 w-7 items-center justify-center text-fg-muted motion-reduce:inline-flex">{tree}</span>
    </span>
  );
}
