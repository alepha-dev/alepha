/**
 * The phone's own browser, opened over the app: a real browser, with its
 * password manager and passkeys, that no page of the app can read.
 *
 * On the web (this class) a page opens in a new tab, and is left to the user.
 */
export class SystemBrowserProvider {
  /**
   * Open a page.
   */
  public async open(url: string): Promise<void> {
    globalThis.window?.open(url, "_blank", "noopener");
  }

  /**
   * Close the page {@link open} showed, if it is still there.
   */
  public async close(): Promise<void> {}
}
