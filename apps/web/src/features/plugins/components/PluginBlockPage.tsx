import { useContext, useState } from "react";
import { Caption, Heading, Stack } from "@read-aware/ui";
import { contributionText } from "@/i18n/plugin-text";
import { AppPartsContext } from "../lib/app-parts";
import { fillsItsPage, holdsShelfParts } from "../lib/plugin-view";
import type { RegisteredBlock } from "../lib/plugin-types";
import { showPluginFailureToast } from "../lib/plugin-toast";
import { PluginBlockView } from "./PluginBlockView";

type PluginBlockPageProps = {
  block: RegisteredBlock;
  place: "page" | "shelf:instead";
  /** It closed itself, or failed, which has been said. */
  onExit: () => void;
};

/** The title over a plugin's page, and whose it is. */
export function PluginPageHeading({ title, pluginName }: { title: string; pluginName: string }) {
  return (
    <Stack gap="xs">
      <Heading as="h1">{title}</Heading>
      {pluginName !== title && <Caption className="text-fg-subtle">{pluginName}</Caption>}
    </Stack>
  );
}

/**
 * A block that is a whole page. Made of the library's parts, it is set like the
 * library page, head and all. One drawing that fills it has all of it to itself,
 * from edge to edge. Anything else is a column under its title, like a plugin's
 * other pages.
 */
export function PluginBlockPage({ block, place, onExit }: PluginBlockPageProps) {
  const parts = useContext(AppPartsContext);
  const [shape, setShape] = useState<"shelf" | "column" | "bare">("column");
  if (!parts) return null;
  const title = contributionText(block.title);
  return (
    <parts.Page title={title} shape={shape}>
      <PluginBlockView
        block={block}
        place={place}
        room="page"
        heading={
          shape === "column" ? (
            <PluginPageHeading title={title} pluginName={contributionText(block.pluginName)} />
          ) : undefined
        }
        onShown={(view) =>
          setShape(!view ? "column" : holdsShelfParts(view) ? "shelf" : fillsItsPage(view) ? "bare" : "column")
        }
        onClose={onExit}
        onFailure={() => {
          showPluginFailureToast(block.pluginName);
          onExit();
        }}
      />
    </parts.Page>
  );
}
