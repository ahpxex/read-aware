import { createFileRoute } from "@tanstack/react-router";
import { PluginsPage } from "@/components/PluginsPage";
import { sitePageMeta } from "@/i18n";

export const Route = createFileRoute("/zh-hant/plugins/")({
  head: ({ match }) => sitePageMeta(match.context.i18n, "plugins"),
  component: () => <PluginsPage locale="zh-hant" />,
});
