import { useId, type ReactNode, useState } from "react";
import { CaretDown } from "@phosphor-icons/react";
import { Collapse } from "./Collapse";
import { cn } from "./lib/cn";

type AccordionItemData = {
  label: string;
  content: ReactNode;
};

type AccordionProps = {
  items: AccordionItemData[];
  type?: "single" | "multiple";
  defaultOpen?: number[];
  className?: string;
};

export function Accordion({ items, type = "single", defaultOpen = [], className }: AccordionProps) {
  const [openIndices, setOpenIndices] = useState<Set<number>>(new Set(defaultOpen));

  function toggle(index: number) {
    setOpenIndices((prev) => {
      const next = new Set(type === "multiple" ? prev : []);
      if (prev.has(index)) {
        next.delete(index);
      } else {
        next.add(index);
      }
      return next;
    });
  }

  return (
    <div className={cn("divide-y divide-border", className)}>
      {items.map((item, i) => (
        <AccordionItem
          key={item.label}
          label={item.label}
          content={item.content}
          open={openIndices.has(i)}
          onToggle={() => toggle(i)}
        />
      ))}
    </div>
  );
}

function AccordionItem({
  label,
  content,
  open,
  onToggle,
}: {
  label: string;
  content: ReactNode;
  open: boolean;
  onToggle: () => void;
}) {
  const id = useId();
  const panelId = `${id}-panel`;
  const triggerId = `${id}-trigger`;

  return (
    <div>
      <h3>
        <button
          id={triggerId}
          type="button"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={onToggle}
          className="flex w-full items-center justify-between py-4 text-left font-sans text-sm font-medium text-fg transition-colors hover:text-fg-muted focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fg"
        >
          {label}
          <CaretDown
            size={16}
            weight="bold"
            className={cn("shrink-0 text-fg-subtle transition-transform duration-200", open && "rotate-180")}
          />
        </button>
      </h3>
      <Collapse id={panelId} role="region" aria-labelledby={triggerId} open={open}>
        <div className={cn("text-sm leading-relaxed text-fg-muted", open && "pb-4")}>{content}</div>
      </Collapse>
    </div>
  );
}
