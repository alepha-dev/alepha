import { expandCommentReferences, LoreViewer } from "@lore/core/web";

import AssistantReplyLink from "./AssistantReplyLink.tsx";

export interface AssistantReplyProps {
  /**
   * The reply's markdown as the model wrote it, streamed or done.
   */
  content: string;
  projectId: number;
  projectSlug: string;
  /**
   * Optional plain-click interceptor for `#Q`, `#F` and `#E` links in Agents
   * mode (#Q5583).
   */
  onReferenceClick?: (href: string) => boolean;
}

/**
 * One assistant reply, rendered as a quest comment is (#Q4569, #Q4687): a
 * bare `#Q12` becomes `[[#Q12]]`, `LoreViewer` resolves every `[[…]]` to a
 * link to its quest, epic, folio, feedback item or release, and hovering one
 * opens its card. Each link still goes through `AssistantReplyLink`, so a
 * path the router does not know stays text, and wears the link style
 * `MarkdownView` hands it.
 *
 * Unlike a comment, a reference reads as `#Q12`, not as its item's title,
 * and the title the model writes after it is kept (#Q4687): a reply naming
 * several items ran their titles inline into one long sentence.
 *
 * No mention is expanded: the assistant addresses the reader, and a
 * `@handle` it writes notifies nobody.
 */
const AssistantReply = (props: AssistantReplyProps) => (
  <LoreViewer
    element={{
      kind: "assistant",
      projectId: props.projectId,
      projectSlug: props.projectSlug,
    }}
    content={AssistantReply.markdown(props.content, props.projectSlug)}
    referenceLabel="reference"
    renderLink={(link) => (
      <AssistantReplyLink
        href={link.href}
        className={link.className}
        onReferenceClick={props.onReferenceClick}
      >
        {link.children}
      </AssistantReplyLink>
    )}
  />
);

/**
 * The reply as `LoreViewer` reads it: a bare `#Q12` becomes `[[#Q12]]`, and
 * a single line break stays one, outside what must stay as written. A reply
 * is a chat message, not a document: a list written one item per line read
 * as one run-on paragraph (#Q4686), where a Lore Chat room kept its lines.
 *
 * Held out on top of what `expandCommentReferences` already keeps (an
 * existing `[[…]]`, a link's target): a whole markdown link, whose label
 * the model often writes as the reference itself (`[#Q12](/acme/quests/12)`,
 * a link already, nested in a second one otherwise); code, closed or still
 * streaming; and a `[[…` the stream has not closed yet, which would flash
 * as a broken reference until its `]]` arrives.
 */
AssistantReply.markdown = (content: string, projectSlug: string): string =>
  content
    .split(
      /(```[\s\S]*?(?:```|$)|`[^`\n]*`|\[[^\]\n]*\]\([^)\n]*\)|\[\[[^\]\n]*\]?$)/g,
    )
    .map((part, index) =>
      index % 2 === 1
        ? part
        : expandCommentReferences(part, {
            projectSlug,
            members: [],
          }).replace(/(?<!\n)\n(?!\n)/g, "  \n"),
    )
    .join("");

export default AssistantReply;
