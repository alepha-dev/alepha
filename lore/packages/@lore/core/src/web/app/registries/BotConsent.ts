/**
 * Whether a person agrees that what they write to a bot goes to the company
 * whose AI answers it (#Q5952). Every page asks before it sends to a bot.
 *
 * The website says so in its privacy policy and asks nothing. The iOS and
 * Android app replaces this with a question, asked once: the App Store wants
 * the permission in the app itself (guideline 5.1.2(i)).
 */
export class BotConsent {
  /**
   * `false` when the person refused: nothing is to be sent.
   */
  public async ask(): Promise<boolean> {
    return true;
  }
}
