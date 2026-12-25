import { createFileRoute } from "@tanstack/react-router";
import { PluginPage } from "@/components/PluginsPage";

export const Route = createFileRoute("/zh-hant/plugins/$pluginId")({
  component: Page,
});

function Page() {
  return <PluginPage locale="zh-hant" pluginId={Route.useParams().pluginId} />;
}
