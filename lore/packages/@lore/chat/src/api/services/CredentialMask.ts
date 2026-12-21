/**
 * Hides known credentials in what a chat stores (#Q5896): a turn's text, its
 * tool trace, a card, a message a bot posts. Exact values, in every form a
 * transcript writes them in: as is, URL-encoded, and JSON-escaped, up to a
 * tool result's JSON inside the transcript's own.
 */
export class CredentialMask {
  /**
   * What replaces a credential. No quote nor backslash, so it stays valid
   * inside a JSON string.
   */
  public static readonly HIDDEN = "[hidden credential]";

  /**
   * How deep a value may sit in JSON inside JSON.
   */
  protected static readonly ESCAPES = 3;

  /**
   * How much of a credential's start a text still being written may show:
   * the prefix Lore displays anyway tells nothing.
   */
  protected static readonly SHOWN_START = 3;

  protected readonly forms: string[];

  protected readonly values: readonly string[];

  constructor(values: readonly string[]) {
    this.values = values;
    const forms = new Set<string>();
    for (const value of values) {
      for (const form of [value, encodeURIComponent(value)]) {
        let escaped = form;
        for (let depth = 0; depth <= CredentialMask.ESCAPES; depth++) {
          forms.add(escaped);
          escaped = JSON.stringify(escaped).slice(1, -1);
        }
      }
    }
    // Longest first: a form that holds another goes before it.
    this.forms = [...forms].sort((a, b) => b.length - a.length);
  }

  /**
   * `text` with every credential hidden.
   */
  public text(text: string): string {
    let masked = text;
    for (const form of this.forms) {
      masked = masked.replaceAll(form, CredentialMask.HIDDEN);
    }
    return masked;
  }

  /**
   * A text cut or still being written: a credential begun at its end is
   * hidden too, so no part of it shows between two flushes.
   */
  public partial(text: string): string {
    const masked = this.text(text);
    let start = masked.length;
    for (const value of this.values) {
      const longest = Math.min(value.length - 1, masked.length);
      for (let size = longest; size > CredentialMask.SHOWN_START; size--) {
        if (masked.endsWith(value.slice(0, size))) {
          start = Math.min(start, masked.length - size);
          break;
        }
      }
    }
    return start === masked.length
      ? masked
      : `${masked.slice(0, start)}${CredentialMask.HIDDEN}`;
  }

  /**
   * A JSON value, every string in it masked.
   */
  public value<T>(value: T): T {
    if (this.forms.length === 0 || value === undefined) return value;
    return JSON.parse(this.text(JSON.stringify(value))) as T;
  }
}
