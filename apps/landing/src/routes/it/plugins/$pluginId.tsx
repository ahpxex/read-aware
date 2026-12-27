import { createFileRoute } from "@tanstack/react-router";
import { PluginPage } from "@/components/PluginsPage";

export const Route = createFileRoute("/it/plugins/$pluginId")({
  component: Page,
});

function Page() {
  return <PluginPage locale="it" pluginId={Route.useParams().pluginId} />;
}
