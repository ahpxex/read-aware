import { createFileRoute } from "@tanstack/react-router";
import { PluginPage } from "@/components/PluginsPage";

export const Route = createFileRoute("/pt-br/plugins/$pluginId")({
  component: Page,
});

function Page() {
  return <PluginPage locale="pt-br" pluginId={Route.useParams().pluginId} />;
}
