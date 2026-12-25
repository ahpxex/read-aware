import { createFileRoute } from "@tanstack/react-router";
import { PluginPage } from "@/components/PluginsPage";

export const Route = createFileRoute("/ja/plugins/$pluginId")({
  component: Page,
});

function Page() {
  return <PluginPage locale="ja" pluginId={Route.useParams().pluginId} />;
}
