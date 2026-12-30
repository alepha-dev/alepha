/**
 * When each word of a growing text was first drawn (its place in the text as
 * it reads, not in the markdown), so it fades in once.
 *
 * The markdown is parsed again each time the text grows, and what draws a
 * word may be replaced: a bold closes, the text moves to the message it
 * becomes. The word's age is kept here, so whatever draws it next goes on
 * from there instead of starting over.
 */
export class MarkdownFade {
  /**
   * How long a word takes to fade in, in milliseconds: the duration of
   * `.alepha-fade-in`.
   */
  public static readonly DURATION_MS = 250;

  protected readonly births: number[] = [];
  protected readonly now: () => number;

  /**
   * The words drawn next are shown at once: they were there already.
   */
  public still = true;

  constructor(now: () => number) {
    this.now = now;
  }

  /**
   * The text now reads as `count` words: those never drawn are born.
   */
  public reach(count: number): void {
    const born = this.still ? Number.NEGATIVE_INFINITY : this.now();
    while (this.births.length < count) this.births.push(born);
  }

  /**
   * The age of a word, or `undefined` once it is as it will stay.
   */
  public age(index: number): number | undefined {
    const age = this.now() - this.births[index];
    return age < MarkdownFade.DURATION_MS ? Math.round(age) : undefined;
  }

  /**
   * A word is still on its way in.
   */
  public isFading(): boolean {
    return (
      this.births.length > 0 && this.age(this.births.length - 1) !== undefined
    );
  }

  /**
   * Only the first `count` words are still the same: the rest is new.
   */
  public keep(count: number): void {
    if (this.births.length > count) this.births.length = count;
  }
}
