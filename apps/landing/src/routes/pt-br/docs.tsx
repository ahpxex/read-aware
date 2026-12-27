import { createFileRoute } from "@tanstack/react-router";
import { DocsLayout } from "@/components/DocsLayout";
import { ensureDocsResources } from "@/i18n";

export const Route = createFileRoute("/pt-br/docs")({
  beforeLoad: ({ context }) => ensureDocsResources(context.i18n, "pt-br"),
  component: () => <DocsLayout locale="pt-br" />,
});
