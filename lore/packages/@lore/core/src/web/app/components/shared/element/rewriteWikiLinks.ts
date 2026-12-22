import { outsideMarkdownCode } from "../../../../../schemas/markdownCodeSegments.ts";
import {
  BROKEN_HREF_PREFIX,
  createWikiLinkResolver,
  type ElementReference,
  formatAttachmentBytes,
  isImageAttachment,
  type WikiLinkResolver,
  type WikiLinkResolverInput,
} from "./wikiLinkResolver.ts";

/**
 * Rewrite `[[#Q12]]` reference tokens and `assets/<name>` attachment paths
 * in element markdown into standard markdown links so the existing `<a>`
 * renderer in MarkdownView handles them.
 *
 * This is the READ-ONLY half of wiki-links: markdown in, markdown out, for
 * `MarkdownView`. The editor never goes through here — it shows the token
 * as typed and leaves the markdown alone. Both call
 * `createWikiLinkResolver`, which is where the resolution rules live
 * and the only place they are allowed to live: two implementations would
 * drift, and the reader would see a live link the editor calls broken.
 *
 * Unresolved references render as a "broken link" marker — a real markdown
 * link with a synthetic `#lore-broken:<reason>` href that the hover-preview
 * wrapper styles distinctly and explains on hover (#107). The original
 * `[[...]]` text is preserved as the label so the author still sees what
 * they typed.
 *
 * A reference whose kind is still loading reads as `#Q12`, muted, until
 * its rows land: a `#lore-pending:<kind>` link, never the broken marker,
 * since nothing is known to be wrong yet.
 *
 * `label` says what a resolved reference reads as: its item's title (the
 * default, every element body), or the reference itself, `#Q12` (an
 * assistant reply, #Q4687, where a run of titles inline made a reply too
 * long to read). A broken one reads as typed, without its brackets in
 * that mode.
 */
export const rewriteWikiLinks = (
  content: string,
  input: WikiLinkResolverInput,
  label: WikiLinkLabel = "title",
): string => rewriteWith(content, () => createWikiLinkResolver(input), label);

/**
 * {@link rewriteWikiLinks} over a resolver the caller holds: the live editor
 * rewrites every reference on screen one by one, and building the lookup
 * maps for each would make a keystroke cost the whole project (#Q5965).
 */
export const rewriteWith = (
  content: string,
  getResolver: () => WikiLinkResolver,
  label: WikiLinkLabel = "title",
): string => {
  if (!content) return content;
  const hasWiki = content.includes("[[");
  const hasAssets = /\]\(assets\//i.test(content);
  if (!hasWiki && !hasAssets) return content;

  const resolver = getResolver();

  // Every pass below is a regex over a raw string, and a regex cannot see a
  // code fence. Running them over the whole document turned `[[1, 2]]` in a
  // ```ts block into a broken-link marker, inside the `<pre>`, on every Lore
  // surface (#1261), and would corrupt a mermaid `A[[Sub]]` node before the
  // diagram parser ever saw it. So the passes only ever see prose.
  return outsideMarkdownCode(content, (segment) =>
    rewriteSegment(segment, resolver, { hasWiki, hasAssets }, label),
  );
};

/**
 * The two rewrites, over one stretch of prose. Split out only so
 * `outsideMarkdownCode` has something to call per segment.
 */
const rewriteSegment = (
  content: string,
  resolver: WikiLinkResolver,
  present: { hasWiki: boolean; hasAssets: boolean },
  label: WikiLinkLabel,
): string => {
  const { hasWiki, hasAssets } = present;

  // Step 0 — `assets/<name>`, the form folio markdown stores for an
  // attachment. Both the embed `![alt](assets/x.webp)` and the plain link
  // `[label](assets/x)` are rewritten, so an attachment can be shown or
  // linked.
  //
  // Spaces ARE allowed in the name: hand-written markdown will not be
  // percent-encoded, and refusing those would resolve nothing for a file
  // called `my photo.webp`. `)` still terminates — that is markdown's own
  // rule, and why `folioAssetPath` encodes parentheses on the way in. The
  // trailing `(?: "[^"]*")?` swallows a markdown title.
  const withAssets = hasAssets
    ? content.replace(
        /(!?)\[([^\]]*)\]\(assets\/([^)\n"]+?)(?:\s+"[^"]*")?\)/gi,
        (full, bang: string, label: string, name: string) => {
          const attachment = resolver.resolveAttachmentByName(
            decodeURIComponent(name),
          );
          if (!attachment) {
            // A missing attachment is reported the same way a missing folio
            // is, rather than left to render as a broken-image icon.
            return `[${escapeMarkdownLabel(full)}](${BROKEN_HREF_PREFIX}attachment-not-found)`;
          }
          const fileUrl = `/api/files/${attachment.fileId}`;
          // A plain link keeps the author's label whatever the type is —
          // only an EMBED of a non-image has to degrade, because there is no
          // image to show.
          if (!bang) return `[${label}](${fileUrl})`;
          if (isImageAttachment(attachment)) {
            return `![${escapeMarkdownLabel(label || attachment.name)}](${fileUrl})`;
          }
          const sizeSuffix =
            attachment.size != null
              ? ` (${formatAttachmentBytes(attachment.size)})`
              : "";
          return `[${escapeMarkdownLabel(`📎 ${attachment.name}${sizeSuffix}`)}](${fileUrl})`;
        },
      )
    : content;

  if (!hasWiki) return withAssets;

  // Step 1 — every `[[...]]` token, and `![[...]]`, its embed. An embed of a
  // file folio shows the image, or links any other file with its size; of
  // anything else there is nothing to show, so it reads as the plain link
  // (#Q5961). A blank one is not a reference and is
  // left exactly as typed; anything else resolves to a link or to a broken
  // marker, never back to prose.
  //
  // A resolved reference read as its title makes the title written right
  // after it (`[[#Q12]] Fix the cart`, `#Q12: Fix the cart`, as a list of
  // quests is naturally written) a repeat, so that one is dropped, or the
  // reader sees it twice (#Q4686). Read as `#Q12`, the title after it is
  // the only one, and stays.
  const token = /(!?)\[\[([^\]\n]+)\]\]/g;
  let out = "";
  let from = 0;
  for (let match = token.exec(withAssets); match;) {
    const [, bang, body] = match;
    const target = resolver.resolve(body);
    out += withAssets.slice(from, match.index);
    from = match.index + match[0].length;
    if (!target) {
      out += match[0];
    } else if (bang && "file" in target && target.file) {
      out += embedOf(target.label, target.href, target.file);
    } else if ("reference" in target && label === "reference") {
      out += `[${target.reference}](${target.href})`;
    } else if (target.kind === "broken" && label === "reference") {
      // Read as the reference too, marked broken by its link: the brackets
      // are the app's syntax, not what the assistant wrote.
      out += `[${escapeMarkdownLabel(body.trim())}](${target.href})`;
    } else {
      out += `[${escapeMarkdownLabel(target.label)}](${target.href})`;
      if (target.kind !== "broken" && target.kind !== "pending") {
        from += repeatedTitleLength(withAssets.slice(from), target.label);
      }
    }
    token.lastIndex = from;
    match = token.exec(withAssets);
  }
  return out + withAssets.slice(from);
};

/**
 * What `![[#F12]]` becomes for a file: the image itself, or a link to the
 * folio naming the file and its size.
 */
const embedOf = (
  title: string,
  href: string,
  file: NonNullable<ElementReference["file"]>,
): string => {
  const shown = {
    fileId: file.id,
    shortId: 0,
    name: file.name,
    mime: file.mimeType,
  };
  return isImageAttachment(shown)
    ? `![${escapeMarkdownLabel(title)}](/api/files/${file.id})`
    : `[${escapeMarkdownLabel(`📎 ${title} (${formatAttachmentBytes(file.size)})`)}](${href})`;
};

/**
 * What a resolved `[[…]]` reference reads as: its item's `title`, or the
 * `reference` itself (`#Q12`). A broken one reads `[[#Q99]]` in the first
 * mode and `#Q99` in the second.
 */
export type WikiLinkLabel = "title" | "reference";

/**
 * How many characters at the start of `rest` repeat `title`: the separator
 * a writer puts between a reference and its title (a space, a colon, a
 * hyphen or a dash), then the title itself, as a whole phrase and in any
 * case. Zero when `rest` does not start with it.
 */
// A string, not a literal: the formatter would write the dashes' escapes
// out as the characters themselves.
const TITLE_SEPARATOR = new RegExp("^[ \\t]*(?:[:\\-\\u2013\\u2014][ \\t]*)?");

const repeatedTitleLength = (rest: string, title: string): number => {
  const name = title.trim();
  if (!name) return 0;
  const separator = TITLE_SEPARATOR.exec(rest)![0];
  if (!separator) return 0;
  const candidate = rest.slice(
    separator.length,
    separator.length + name.length,
  );
  if (candidate.toLowerCase() !== name.toLowerCase()) return 0;
  const next = rest.charAt(separator.length + name.length);
  if (/[\p{L}\p{N}_]/u.test(next)) return 0;
  return separator.length + name.length;
};

/**
 * Escape characters that would break a markdown link label. Brackets are
 * the main concern; titles with literal `]` would terminate the label
 * early and leave the URL on the page as text.
 */
const escapeMarkdownLabel = (s: string): string =>
  s.replace(/[\\[\]]/g, (c) => `\\${c}`);
