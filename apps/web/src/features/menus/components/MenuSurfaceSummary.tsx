import { Fragment } from "react";
import { Plus } from "@phosphor-icons/react";
import { useArrangedItems } from "../hooks/useArrangedItems";
import { useMenuCatalog, useMenuLayouts } from "../hooks/useMenuLayouts";
import { composerLayout, isComposerSurface, type MenuSurface } from "../state/menu-config";

/** What a bar holds, as it looks: its icons in order, or the navigation's page names. For the row that opens its page. */
export function MenuSurfaceSummary({ surface }: { surface: MenuSurface }) {
  const catalog = useMenuCatalog();
  const itemById = useArrangedItems(surface, catalog.known[surface]);
  const layout = useMenuLayouts()[surface];
  const { beside, inMenu } = isComposerSurface(surface)
    ? composerLayout(layout)
    : { beside: layout.visible, inMenu: [] };
  const items = beside.flatMap((id) => itemById.get(id) ?? []);
  if (surface === "primaryNav")
    return items.map((item, index) => (
      <Fragment key={item.id}>
        {index > 0 && <span className="px-1.5 text-fg-subtle/60">/</span>}
        {item.label}
      </Fragment>
    ));
  return (
    <span className="flex items-center gap-2.75">
      <span className="sr-only">{items.map((item) => item.label).join(", ")}</span>
      {inMenu.length > 0 && <Plus size={15} aria-hidden="true" className="shrink-0" />}
      {items.map((item) => (
        <span key={item.id} aria-hidden="true" className="flex shrink-0">
          {item.icon}
        </span>
      ))}
    </span>
  );
}
