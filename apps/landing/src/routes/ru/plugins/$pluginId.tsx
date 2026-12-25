import { createFileRoute } from "@tanstack/react-router";
import { PluginPage } from "@/components/PluginsPage";

export const Route = createFileRoute("/ru/plugins/$pluginId")({
  component: Page,
});

function Page() {
  return <PluginPage locale="ru" pluginId={Route.useParams().pluginId} />;
}
