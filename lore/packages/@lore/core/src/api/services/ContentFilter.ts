import { z } from "alepha";
import { $parameter } from "alepha/api/parameters";
import { BadRequestError } from "alepha/server";

/**
 * The words this instance refuses in a message or a comment (#Q6165), a list
 * the admin writes in Admin > Parameters. Empty by default: whoever runs a
 * Lore decides what is said on it.
 *
 * A basic filter, on purpose: it matches whole words, whatever their case and
 * accents, and nothing else. What it misses is reported.
 */
export class ContentFilter {
  /**
   * What is neither a word nor the punctuation around and inside words.
   */
  protected static readonly SYMBOL = /[^\p{L}\p{N}\p{M}\p{Cf}\s'’.,;:!?"-]/u;

  moderation = $parameter({
    name: "lore.moderation",
    description:
      "Words and phrases no message or comment may hold, one per entry. Matched as whole words, whatever their case and accents.",
    schema: z.object({
      // Optional for the reason `LegalPages.legal` gives. Open-ended: the
      // admin types new entries (#Q6375).
      blockedWords: z
        .array(z.string().max(100))
        .max(1000)
        .meta({ $control: { createNewEntry: true } })
        .optional(),
    }),
    default: {},
  });

  /**
   * The first blocked word or phrase `text` holds, as the admin wrote it.
   */
  public async find(text: string): Promise<string | undefined> {
    const words = (await this.moderation.get())?.blockedWords ?? [];
    if (words.length === 0 || !text) return undefined;
    // One space around every word, so a whole word is a plain search.
    const said = ` ${this.words(text)} `;
    const written = this.fold(text);
    return words.find((word) => {
      if (ContentFilter.SYMBOL.test(word)) {
        return this.holds(written, this.fold(word).trim());
      }
      const wanted = this.words(word);
      return wanted !== "" && said.includes(` ${wanted} `);
    });
  }

  /**
   * Refuse a text holding a blocked word, naming it: whoever wrote it knows
   * what to change.
   */
  public async assertAllowed(text: string): Promise<void> {
    const word = await this.find(text);
    if (word !== undefined) {
      throw new BadRequestError(
        `The word "${word.trim()}" is not allowed here. Remove it and send again.`,
      );
    }
  }

  /**
   * Whether a text holds an entry with symbols, such as `c++`, exactly as
   * written and not inside a longer word. Reading it as its letters alone
   * would refuse every `c`.
   */
  protected holds(text: string, entry: string): boolean {
    if (!/[\p{L}\p{N}]/u.test(entry)) return false;
    for (
      let at = text.indexOf(entry);
      at !== -1;
      at = text.indexOf(entry, at + 1)
    ) {
      const around = [
        text.slice(0, at).at(-1),
        text.slice(at + entry.length).at(0),
      ];
      if (!around.some((it) => it && /[\p{L}\p{N}]/u.test(it))) return true;
    }
    return false;
  }

  /**
   * Lower case, without accents or invisible characters, one space where
   * there was any blank.
   */
  protected fold(text: string): string {
    return text
      .normalize("NFKD")
      .replace(/[\p{M}\p{Cf}]/gu, "")
      .toLowerCase()
      .replace(/\s+/g, " ");
  }

  /**
   * The words of a text, lower case, without accents, one space apart.
   * Invisible characters go first: one inside a word would hide it.
   */
  protected words(text: string): string {
    return this.fold(text)
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim();
  }
}
