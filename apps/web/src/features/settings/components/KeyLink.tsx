import { useExternalLink } from "@/hooks/useExternalLink";

/** The way to a provider's own page of API keys, in the note under a key's field. */
export function KeyLink({ href, children }: { href: string; children: string }) {
  const openExternalLink = useExternalLink();
  return (
    <a
      className="touch-target underline underline-offset-4 hover:text-fg"
      href={href}
      onClick={openExternalLink}
      target="_blank"
      rel="noopener noreferrer"
    >
      {children}
    </a>
  );
}
