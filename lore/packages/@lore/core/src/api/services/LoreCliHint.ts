import { $inject, Alepha } from "alepha";

/**
 * How Lore's own messages tell someone to reach it from a shell (#Q4784).
 *
 * The `lore` CLI has no default instance (#Q4777), so a bare "run `lore
 * login`" fails on a fresh shell with exit code 3. Every hint names this
 * instance instead, from `PUBLIC_URL`, as the rest of Lore builds its links.
 *
 * The form is `LORE_URL=<url> lore login`: every CLI version reads
 * `LORE_URL`, while `lore login <url>` needs one that takes the argument.
 */
export class LoreCliHint {
  protected readonly alepha = $inject(Alepha);

  /**
   * This instance's public origin, without its trailing slash; undefined
   * while `PUBLIC_URL` is not set.
   */
  public instanceUrl(): string | undefined {
    return (
      String(this.alepha.env.PUBLIC_URL ?? "")
        .trim()
        .replace(/\/+$/, "") || undefined
    );
  }

  /**
   * The sign-in line, naming this instance: `LORE_URL=<url> lore login`.
   */
  public login(): string {
    return `LORE_URL=${this.instanceUrl() ?? "<this Lore's URL>"} lore login`;
  }

  /**
   * Both ways a shell authenticates to this instance, as one sentence.
   */
  public authentication(): string {
    const url = this.instanceUrl() ?? "<this Lore's URL>";
    return `Run it in a shell that can authenticate to this Lore: \`LORE_URL=${url} lore login\` on a machine with a browser, or LORE_URL=${url} with LORE_API_KEY set from the account's API keys page. Your MCP session's credential does not reach a shell.`;
  }
}
