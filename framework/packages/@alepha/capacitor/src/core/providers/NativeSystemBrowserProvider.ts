import { $logger } from "alepha/logger";

import { SystemBrowserProvider } from "./SystemBrowserProvider.ts";

/**
 * The system browser through `@capacitor/browser`: `SFSafariViewController`
 * on iOS, a Custom Tab on Android.
 */
export class NativeSystemBrowserProvider extends SystemBrowserProvider {
  protected readonly log = $logger();

  public override async open(url: string): Promise<void> {
    const { Browser } = await import("@capacitor/browser");
    await Browser.open({ url });
  }

  public override async close(): Promise<void> {
    const { Browser } = await import("@capacitor/browser");
    try {
      await Browser.close();
    } catch (error) {
      // Android has no way to close a Custom Tab: coming back to the app
      // already put it behind.
      this.log.debug("The system browser was not closed", error);
    }
  }
}
