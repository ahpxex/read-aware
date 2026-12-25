import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { buttonClassName } from "@read-aware/ui";
import { useDocumentLang } from "../hooks/useDocumentLang";
import { usePlugins } from "../hooks/usePlugins";
import { useSiteCopy } from "../i18n/use-site-copy";
import { localizePath, type Locale } from "../lib/i18n";
import { pluginAppUrl, pluginSourceUrl, pluginText, type PluginListing } from "../lib/marketplace";
import { CONTACT_EMAIL, MARKETPLACE_REPO_URL } from "../lib/site";
import { SiteFooter } from "./SiteFooter";
import { SiteHeader } from "./SiteHeader";

function PluginsShell({ locale, children }: { locale: Locale; children: ReactNode }) {
  useDocumentLang(locale);
  return (
    <div className="min-h-screen bg-paper text-fg">
      <div className="mx-auto max-w-3xl px-6">
        <SiteHeader locale={locale} />
        <main className="max-w-[40rem] pb-12 pt-6 sm:pt-8">{children}</main>
        <SiteFooter locale={locale} />
      </div>
    </div>
  );
}

/** Every plugin in the marketplace, each with a page of its own. */
export function PluginsPage({ locale }: { locale: Locale }) {
  const copy = useSiteCopy("plugins");
  const state = usePlugins();
  return (
    <PluginsShell locale={locale}>
      <h1 className="text-[2rem] font-medium tracking-tight">{copy.title}</h1>
      <p className="mt-3 text-[1.0625rem] leading-relaxed text-fg-muted">{copy.lead}</p>
      <div className="mt-10" aria-busy={state.status === "loading"}>
        {state.status === "failed" ? (
          <MarketplaceUnread />
        ) : state.status === "ready" ? (
          <ul className="border-b border-border">
            {state.plugins.map((plugin) => {
              const { name, description } = pluginText(plugin, locale);
              return (
                <li key={plugin.id} className="border-t border-border py-5">
                  <h2 className="text-[1.0625rem] font-medium">
                    <Link
                      to={localizePath(`/plugins/${plugin.id}`, locale) as never}
                      className="underline decoration-border underline-offset-4 transition-colors hover:decoration-fg"
                    >
                      {name}
                    </Link>
                  </h2>
                  {plugin.author && <p className="mt-0.5 text-[0.9375rem] text-fg-subtle">{plugin.author}</p>}
                  <p className="mt-1.5 leading-relaxed text-fg-muted">{description}</p>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="text-fg-muted">{copy.loading}</p>
        )}
      </div>
    </PluginsShell>
  );
}

/** One plugin. The app shares its address, and opens it when it is installed. */
export function PluginPage({ locale, pluginId }: { locale: Locale; pluginId: string }) {
  const copy = useSiteCopy("plugins");
  const state = usePlugins();
  const plugin = state.status === "ready" ? state.plugins.find(({ id }) => id === pluginId) : undefined;
  return (
    <PluginsShell locale={locale}>
      <p className="mb-6 text-[0.9375rem]">
        <Link to={localizePath("/plugins", locale) as never} className="text-fg-muted transition-colors hover:text-fg">
          {copy.all}
        </Link>
      </p>
      {plugin ? (
        <PluginArticle locale={locale} plugin={plugin} />
      ) : state.status === "loading" ? (
        <p className="text-fg-muted">{copy.loading}</p>
      ) : state.status === "failed" ? (
        <MarketplaceUnread />
      ) : (
        <>
          <h1 className="text-[2rem] font-medium tracking-tight">{copy.missingTitle}</h1>
          <p className="mt-3 text-[1.0625rem] leading-relaxed text-fg-muted">{copy.missing}</p>
        </>
      )}
    </PluginsShell>
  );
}

function PluginArticle({ locale, plugin }: { locale: Locale; plugin: PluginListing }) {
  const copy = useSiteCopy("plugins");
  const { name, description } = pluginText(plugin, locale);
  const report = `mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent(`Plugin report: ${plugin.id} ${plugin.version}`)}`;
  const link = "underline decoration-border underline-offset-4 transition-colors hover:decoration-fg";
  return (
    <article>
      <title>{`${name} — ReadAware`}</title>
      <h1 className="text-[2rem] font-medium tracking-tight">{name}</h1>
      <p className="mt-2 text-[0.9375rem] text-fg-subtle">
        {[plugin.author, plugin.version].filter(Boolean).join(" · ")}
      </p>
      <p className="mt-5 text-[1.0625rem] leading-relaxed">{description}</p>
      <div className="mt-8 flex flex-wrap items-center gap-x-6 gap-y-3">
        <a href={pluginAppUrl(plugin.id)} className={buttonClassName({ variant: "solid" })}>
          {copy.open}
        </a>
        <Link to={localizePath("/docs/install", locale) as never} className={link}>
          {copy.get}
        </Link>
      </div>
      <p className="mt-8 leading-relaxed text-fg-muted">{copy.permissions}</p>
      <p className="mt-6 flex flex-wrap gap-x-6 gap-y-2 text-[0.9375rem] text-fg-muted">
        <a href={pluginSourceUrl(plugin.id)} target="_blank" rel="noopener noreferrer" className={link}>
          {copy.source}
        </a>
        <a href={report} className={link}>
          {copy.report}
        </a>
      </p>
    </article>
  );
}

function MarketplaceUnread() {
  const copy = useSiteCopy("plugins");
  return (
    <p className="leading-relaxed text-fg-muted">
      {copy.failed}{" "}
      <a href={MARKETPLACE_REPO_URL} className="underline underline-offset-4 hover:text-fg">
        GitHub
      </a>
    </p>
  );
}
