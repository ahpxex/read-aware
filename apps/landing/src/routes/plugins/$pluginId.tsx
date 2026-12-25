import { createFileRoute } from "@tanstack/react-router";
import { PluginPage } from "@/components/PluginsPage";

export const Route = createFileRoute("/plugins/$pluginId")({
  component: Page,
});

function Page() {
  return <PluginPage locale="en" pluginId={Route.useParams().pluginId} />;
}
