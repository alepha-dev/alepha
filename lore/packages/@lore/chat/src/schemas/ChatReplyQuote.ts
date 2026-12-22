import type { ChatMessageResource } from "../api/schemas/chatMessageResourceSchema.ts";
import type { ChatReplyTarget } from "../api/schemas/chatReplyTargetSchema.ts";

/**
 * The quoted line of a reply (#Q5991), made from the message it answers: by
 * the server for a page, and by the page itself when a live frame changes
 * the original, so both say the same.
 */
export class ChatReplyQuote {
  /**
   * The longest line kept: the row truncates it to its width anyway.
   */
  public static readonly MAX = 200;

  public static of(
    message: Pick<
      ChatMessageResource,
      | "id"
      | "authorId"
      | "agent"
      | "agentId"
      | "agentName"
      | "agentSprite"
      | "body"
      | "cardsText"
      | "deletedAt"
    > & { attachments: Array<{ mimeType: string }> },
  ): ChatReplyTarget {
    if (message.deletedAt) return ChatReplyQuote.deleted(message.id);
    const files = message.attachments;
    return {
      id: message.id,
      deleted: false,
      ...(message.authorId ? { authorId: message.authorId } : {}),
      ...(message.agent ? { agent: message.agent } : {}),
      ...(message.agentId ? { agentId: message.agentId } : {}),
      ...(message.agentName ? { agentName: message.agentName } : {}),
      ...(message.agentSprite ? { agentSprite: message.agentSprite } : {}),
      excerpt:
        ChatReplyQuote.line(message.body) ||
        ChatReplyQuote.line(message.cardsText ?? ""),
      ...(files.length
        ? {
            file: files.some((it) => it.mimeType.startsWith("image/"))
              ? ("image" as const)
              : ("file" as const),
          }
        : {}),
    };
  }

  public static deleted(id: string): ChatReplyTarget {
    return { id, deleted: true, excerpt: "" };
  }

  /**
   * Markdown as one line of plain text: its marks go, its words and its
   * `#Q12` references stay.
   */
  public static line(markdown: string): string {
    const flat = markdown
      .replace(/^\s*(```|~~~).*$/gm, " ")
      .replace(/!?\[([^\][]*)\]\([^)]*\)/g, "$1")
      .replace(/\[\[([^\][]+)\]\]/g, "$1")
      .replace(/^\s*(?:#{1,6}\s+|>\s?|[-*+]\s+(?:\[[ xX]\]\s+)?)/gm, "")
      .replace(/(\*\*|__|~~|`)/g, "")
      .replace(/(^|[^\w*])\*(\S(?:[^*\n]*\S)?)\*(?![\w*])/g, "$1$2")
      .replace(/(^|\W)_(\S(?:[^_\n]*\S)?)_(?!\w)/g, "$1$2")
      .replace(/\s+/g, " ")
      .trim();
    return flat.length > ChatReplyQuote.MAX
      ? `${flat.slice(0, ChatReplyQuote.MAX - 1)}…`
      : flat;
  }
}
