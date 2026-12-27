import { createFileRoute } from "@tanstack/react-router";
import { PluginPage } from "@/components/PluginsPage";

export const Route = createFileRoute("/ko/plugins/$pluginId")({
  component: Page,
});

function Page() {
  return <PluginPage locale="ko" pluginId={Route.useParams().pluginId} />;
}
