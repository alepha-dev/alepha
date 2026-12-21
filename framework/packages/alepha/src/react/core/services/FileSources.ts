/**
 * How a page shows, reads and opens the files its server keeps behind a
 * session, such as `/api/files/:id`.
 *
 * On the web (this class) the browser does it all: the session is a cookie,
 * so a file's URL is what an `<img>` takes. A shell whose page is not served
 * by the API holds a token instead, which an `<img>` cannot send: it replaces
 * this service with one that loads the file first.
 *
 * Components read it through {@link useFileSource}.
 */
export class FileSources {
  /**
   * What an element's `src` takes for this URL, or `undefined` when the file
   * must be loaded first, with {@link acquire}.
   */
  public direct(url: string): string | undefined {
    return url;
  }

  /**
   * Load a file and return the URL an element shows it from. Give it back
   * with {@link release} once nothing shows it.
   */
  public async acquire(url: string): Promise<string> {
    return url;
  }

  /**
   * Nothing shows this file any more: one call for each {@link acquire}.
   */
  public release(_url: string): void {}

  /**
   * Request a file with the session.
   */
  public async fetch(url: string, init: RequestInit = {}): Promise<Response> {
    return await fetch(url, { credentials: "include", ...init });
  }

  /**
   * Open a file beside the page: a new tab on the web.
   */
  public async open(url: string, _name?: string): Promise<void> {
    globalThis.window?.open(url, "_blank", "noopener");
  }
}
