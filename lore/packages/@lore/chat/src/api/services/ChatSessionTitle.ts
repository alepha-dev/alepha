/**
 * The title a bot gives a personal session (#Q5987). The session's first turn
 * asks for it as a tagged last line of the answer, so it costs the member no
 * wait and no second run; the tag is taken out of everything shown or stored.
 */
export class ChatSessionTitle {
  public static readonly MAX = 80;

  protected static readonly OPEN = "<session-title>";
  protected static readonly CLOSE = "</session-title>";
  protected static readonly TAGGED =
    /\s*<session-title>([\s\S]*?)<\/session-title>/g;

  /**
   * What the first turn's prompt asks.
   */
  public static readonly REQUEST = `End your answer with one last line, alone: ${ChatSessionTitle.OPEN}a title for this conversation${ChatSessionTitle.CLOSE}. Write three to six words about its subject, in the member's language, with no final period. Lore takes the line out of your answer and names the conversation with it: never mention it.`;

  /**
   * `text` without its titles, and the first of them that says something.
   */
  public take(text: string): { text: string; title?: string } {
    let title: string | undefined;
    const rest = text.replace(ChatSessionTitle.TAGGED, (_tag, raw: string) => {
      title ??= this.clean(raw);
      return "";
    });
    return { text: rest, ...(title ? { title } : {}) };
  }

  /**
   * A text cut or still being written, less the title begun at its end, so
   * no part of the tag shows between two flushes.
   */
  public cut(text: string): string {
    const { text: rest } = this.take(text);
    const open = rest.lastIndexOf(ChatSessionTitle.OPEN);
    if (open >= 0) return rest.slice(0, open).trimEnd();
    const start = rest.lastIndexOf("<");
    return start >= 0 && ChatSessionTitle.OPEN.startsWith(rest.slice(start))
      ? rest.slice(0, start).trimEnd()
      : rest;
  }

  /**
   * The first line of a text that holds a word, as a title: the fallback
   * when the bot gave none.
   */
  public firstLine(text: string): string | undefined {
    return this.clean(text);
  }

  protected clean(raw: string): string | undefined {
    for (const line of raw.split("\n")) {
      if (!/[\p{L}\p{N}]/u.test(line)) continue;
      const title = line
        .trim()
        .replace(/^(?:#{1,6}|[-*+>]|\d+\.)\s+/, "")
        .replace(/\*\*|__|`/g, "")
        .replace(/^["'«“”\s]+|["'»“”\s]+$/g, "")
        .slice(0, ChatSessionTitle.MAX)
        .trim();
      if (title) return title;
    }
    return undefined;
  }
}
