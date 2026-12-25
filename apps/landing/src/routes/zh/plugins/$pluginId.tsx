import { createFileRoute } from "@tanstack/react-router";
import { PluginPage } from "@/components/PluginsPage";

export const Route = createFileRoute("/zh/plugins/$pluginId")({
  component: Page,
});

function Page() {
  return <PluginPage locale="zh" pluginId={Route.useParams().pluginId} />;
}
