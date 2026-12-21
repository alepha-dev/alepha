import { CapacitorConfigProvider } from "@alepha/capacitor";
import { PublicUrl } from "@lore/core/web";
import { $inject, Alepha } from "alepha";
import { ReactBrowserProvider } from "alepha/react/router";

/**
 * The app's page is served from the phone, so the public address is the API's
 * (#Q5950). There are no tabs either: a page opens in place, and the back
 * button returns.
 */
export class NativePublicUrl extends PublicUrl {
  protected readonly alepha = $inject(Alepha);
  protected readonly config = $inject(CapacitorConfigProvider);

  public override origin(): string {
    const apiUrl = this.config.get()?.apiUrl;
    return apiUrl ? new URL(apiUrl).origin : super.origin();
  }

  public override open(path: string): void {
    void this.alepha.inject(ReactBrowserProvider).push(path);
  }
}
