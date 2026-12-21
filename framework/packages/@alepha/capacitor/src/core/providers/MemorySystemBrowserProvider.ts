import { SystemBrowserProvider } from "./SystemBrowserProvider.ts";

/**
 * Records the pages a spec's app opened.
 */
export class MemorySystemBrowserProvider extends SystemBrowserProvider {
  public opened: string[] = [];
  public closed = 0;

  public override async open(url: string): Promise<void> {
    this.opened.push(url);
  }

  public override async close(): Promise<void> {
    this.closed++;
  }
}
