import { useAtomValue } from "jotai";
import { offeredBlocksAtom } from "../state/block-places";
import { PluginBlockView } from "./PluginBlockView";
import { BlockHeading } from "./PluginPlace";

/** A plugin's block where a view names it, its own plugin's or another's. One that is not there now is left out. */
export function NamedPluginBlock({ name }: { name: string }) {
  const block = useAtomValue(offeredBlocksAtom).find(({ key }) => key === name);
  return block ? <PluginBlockView block={block} place="view" heading={<BlockHeading block={block} />} /> : null;
}
