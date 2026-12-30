import { createFileRoute } from "@tanstack/react-router";
import { PluginPage } from "@/components/PluginsPage";

export const Route = createFileRoute("/tr/plugins/$pluginId")({
  component: Page,
});

function Page() {
  return <PluginPage locale="tr" pluginId={Route.useParams().pluginId} />;
}
