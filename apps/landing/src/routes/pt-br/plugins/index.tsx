import { createFileRoute } from "@tanstack/react-router";
import { PluginsPage } from "@/components/PluginsPage";
import { sitePageMeta } from "@/i18n";

export const Route = createFileRoute("/pt-br/plugins/")({
  head: ({ match }) => sitePageMeta(match.context.i18n, "plugins"),
  component: () => <PluginsPage locale="pt-br" />,
});
