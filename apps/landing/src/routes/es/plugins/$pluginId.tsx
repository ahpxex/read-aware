import { createFileRoute } from "@tanstack/react-router";
import { PluginPage } from "@/components/PluginsPage";

export const Route = createFileRoute("/es/plugins/$pluginId")({
  component: Page,
});

function Page() {
  return <PluginPage locale="es" pluginId={Route.useParams().pluginId} />;
}
