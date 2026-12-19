import { cn, textLinkUnderlineClassName } from "@alepha/ui";
import { useRouter } from "alepha/react/router";
import { Fragment, type MouseEvent, useMemo } from "react";

import { expandCommentReferences } from "../../../../../schemas/commentReferences.ts";
import {
  formatReference,
  parseTypedReference,
} from "../../../../../schemas/typedReference.ts";
import { isPlainLeftClick } from "../../../hooks/useInspectorReference.ts";
import { useElementLinks } from "./useElementLinks.ts";
import WikiLinkHoverProvider from "./WikiLinkHoverProvider.tsx";
import { BROKEN_HREF_PREFIX, PENDING_HREF_PREFIX } from "./wikiLinkResolver.ts";

export interface InlineTypedReferencesProps {
  /**
   * Plain text (single-line title or multi-line prompt) scanned for typed
   * references (`#<Letter><ID>`, e.g. `#Q5349`, `#F12`, `#E3`).
   */
  text: string;
  projectId: number;
  projectSlug: string;
  /**
   * Optional plain-click interceptor for `#Q`, `#F`, `#E` links (for example,
   * opening the item in the Agents inspector pane without leaving Agents mode).
   */
  onReferenceClick?: (href: string) => boolean;
  /**
   * Extra classes on the inline hover-provider `<span>`.
   */
  className?: string;
  /**
   * Extra classes on rendered reference `<a>` elements.
   */
  linkClassName?: string;
  /**
   * Optional `data-testid` for rendered reference `<a>` elements.
   *
   * @default "inline-typed-reference"
   */
  linkTestId?: string;
}

/**
 * Inline typed-reference renderer (`#<Letter><ID>` -> link + hover card) for
 * plain-text surfaces such as Agents session titles and user prompts (#Q5622).
 *
 * Reuses `@lore/core`'s exact reference grammar (`expandCommentReferences` +
 * `parseTypedReference`) and resolver (`useElementLinks` +
 * `WikiLinkHoverProvider`) with `referenceLabel="reference"` formatting so
 * `#Q5349` stays compact without turning leading `#` or markdown syntax into
 * block elements. Code fences, inline code spans, and existing markdown links
 * are preserved verbatim as plain text.
 */
const InlineTypedReferences = (props: InlineTypedReferencesProps) => {
  // Cross-module reference paths (`/slug/quests/12`, `/slug/folios/4`, ...)
  // are resolved dynamically by `ElementReferenceRegistry`.
  const router = useRouter<any>();

  const { tokens, lookupContent } = useMemo(
    () => tokenizeInlineReferences(props.text, props.projectSlug),
    [props.text, props.projectSlug],
  );

  const element = useMemo(
    () => ({
      kind: "assistant" as const,
      projectId: props.projectId,
      projectSlug: props.projectSlug,
    }),
    [props.projectId, props.projectSlug],
  );

  const { attachments, resolve } = useElementLinks(
    element,
    lookupContent,
    "reference",
  );

  if (!lookupContent) {
    return <span className={props.className}>{props.text}</span>;
  }

  const handleAnchorClick = (
    event: MouseEvent<HTMLAnchorElement>,
    href: string,
  ) => {
    if (
      href.startsWith(BROKEN_HREF_PREFIX) ||
      href.startsWith(PENDING_HREF_PREFIX)
    ) {
      event.preventDefault();
      return;
    }
    if (!isPlainLeftClick(event)) return;
    if (props.onReferenceClick?.(href)) {
      event.preventDefault();
      return;
    }
    if (router.matches(href)) {
      event.preventDefault();
      void router.push(href);
    }
  };

  return (
    <WikiLinkHoverProvider
      as="span"
      projectId={props.projectId}
      projectSlug={props.projectSlug}
      attachments={attachments}
      className={props.className}
    >
      {tokens.map((token, index) => {
        if (token.kind === "text") {
          return <Fragment key={index}>{token.text}</Fragment>;
        }
        const target = resolve(token.token);
        if (!target) {
          return <Fragment key={index}>{token.formatted}</Fragment>;
        }
        const isPending = target.href.startsWith(PENDING_HREF_PREFIX);
        const isBroken = target.href.startsWith(BROKEN_HREF_PREFIX);
        const isExternal = /^https?:\/\//i.test(target.href);
        const label =
          "reference" in target ? target.reference : token.formatted;
        return (
          <a
            key={index}
            href={target.href}
            target={isExternal ? "_blank" : undefined}
            rel={isExternal ? "noopener noreferrer" : undefined}
            data-testid={props.linkTestId ?? "inline-typed-reference"}
            onClick={(event) => handleAnchorClick(event, target.href)}
            className={cn(
              !isPending && textLinkUnderlineClassName,
              !isPending && !isBroken && "text-link font-medium",
              props.linkClassName,
            )}
          >
            {label}
          </a>
        );
      })}
    </WikiLinkHoverProvider>
  );
};

export default InlineTypedReferences;

type InlineReferenceToken =
  | { kind: "text"; text: string }
  | { kind: "ref"; token: string; formatted: string };

const SKIP_INLINE_SEGMENT_RE =
  /(```[\s\S]*?(?:```|$)|`[^`\n]*`|\[[^\]\n]*\]\([^)\n]*\))/g;

const WIKI_TOKEN_RE = /(\[\[[^\]\n]+\]\])/g;

const tokenizeInlineReferences = (
  input: string,
  projectSlug: string,
): { tokens: InlineReferenceToken[]; lookupContent: string } => {
  if (!input || !projectSlug) {
    return {
      tokens: input ? [{ kind: "text", text: input }] : [],
      lookupContent: "",
    };
  }

  const tokens: InlineReferenceToken[] = [];
  const lookupRefs: string[] = [];
  const segments = input.split(SKIP_INLINE_SEGMENT_RE);

  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i];
    if (!segment) continue;

    if (i % 2 === 1) {
      tokens.push({ kind: "text", text: segment });
      continue;
    }

    const expanded = expandCommentReferences(segment, {
      projectSlug,
      members: [],
    });
    const pieces = expanded.split(WIKI_TOKEN_RE);

    for (let j = 0; j < pieces.length; j++) {
      const piece = pieces[j];
      if (!piece) continue;

      if (j % 2 === 1) {
        const inner = piece.slice(2, -2);
        const typed = parseTypedReference(inner);
        if (typed) {
          const formatted = formatReference(typed.kind, typed.id);
          tokens.push({ kind: "ref", token: inner, formatted });
          lookupRefs.push(`[[${formatted}]]`);
          continue;
        }
      }
      tokens.push({ kind: "text", text: piece });
    }
  }

  return {
    tokens,
    lookupContent: lookupRefs.join(" "),
  };
};
