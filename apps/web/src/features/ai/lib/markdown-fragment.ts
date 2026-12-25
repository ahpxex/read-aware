/**
 * In-reply fragment links: footnote citations (`[^1]`), their `↩` back-links,
 * and any `[label](#anchor)` a model writes. They point inside the same reply,
 * never at a page to open externally.
 *
 * Streamdown clobber-prefixes every rendered id and name, so model-written HTML
 * (`<a id="root">`, `<img name="config">`) cannot collide with app ids or
 * shadow `window`/`document` named properties. A footnote's href carries the
 * prefix already (`#user-content-fn-1`); a model's own `#anchor` does only when
 * its target is in the same rendered block. Both sides keep the same
 * percent-encoding, so nothing is decoded. Each reply restarts its footnote
 * numbering, so ids repeat across a transcript and resolution must stay inside
 * one reply.
 */

const ID_PREFIX = "user-content-";

/** Class on the root of one rendered reply; also the scope for fragment lookups. */
export const MARKDOWN_REPLY_CLASS = "ra-chat-markdown";

export function isFragmentHref(href: string): boolean {
  return href.length > 1 && href.startsWith("#");
}

/** The rendered element id a fragment href refers to. */
export function fragmentTargetId(href: string): string {
  const fragment = href.slice(1);
  return fragment.startsWith(ID_PREFIX) ? fragment : ID_PREFIX + fragment;
}
