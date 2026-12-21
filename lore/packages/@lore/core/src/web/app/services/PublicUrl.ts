/**
 * This Lore's address as somebody else opens it: what a copied link and an
 * install command name.
 *
 * On the website it is the page's own origin. The mobile app is served from
 * the phone itself (`https://localhost`), so it replaces this service.
 */
export class PublicUrl {
  public origin(): string {
    return globalThis.location?.origin ?? "";
  }

  /**
   * The link to a page, from its path.
   */
  public of(path: string): string {
    return `${this.origin()}${path}`;
  }

  /**
   * Show a page beside this one: a new tab.
   */
  public open(path: string): void {
    window.open(path, "_blank", "noopener,noreferrer");
  }
}
