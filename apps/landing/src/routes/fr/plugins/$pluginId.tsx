import { createFileRoute } from "@tanstack/react-router";
import { PluginPage } from "@/components/PluginsPage";

export const Route = createFileRoute("/fr/plugins/$pluginId")({
  component: Page,
});

function Page() {
  return <PluginPage locale="fr" pluginId={Route.useParams().pluginId} />;
}
