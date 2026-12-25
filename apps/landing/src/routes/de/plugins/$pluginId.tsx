import { createFileRoute } from "@tanstack/react-router";
import { PluginPage } from "@/components/PluginsPage";

export const Route = createFileRoute("/de/plugins/$pluginId")({
  component: Page,
});

function Page() {
  return <PluginPage locale="de" pluginId={Route.useParams().pluginId} />;
}
