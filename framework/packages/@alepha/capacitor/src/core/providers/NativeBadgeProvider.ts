import { Capacitor, registerPlugin } from "@capacitor/core";

import { BadgeProvider } from "./BadgeProvider.ts";

interface BadgeNativePlugin {
  checkPermissions(): Promise<{ display: string }>;
  set(options: { count: number }): Promise<void>;
}

/**
 * The icon's number over `@capawesome/capacitor-badge`, on iOS only: Android
 * has no such number, its launchers show a dot of their own for a
 * notification that waits.
 *
 * Talks to the registered native `Badge` plugin through `registerPlugin`, so
 * an app that does not install it never hits a bundler resolution error and
 * `isAvailable()` is `false`.
 */
export class NativeBadgeProvider extends BadgeProvider {
  protected plugin?: BadgeNativePlugin;

  protected getPlugin(): BadgeNativePlugin {
    this.plugin ??= registerPlugin<BadgeNativePlugin>("Badge");
    return this.plugin;
  }

  public override isAvailable(): boolean {
    return (
      Capacitor.getPlatform() === "ios" && Capacitor.isPluginAvailable("Badge")
    );
  }

  /**
   * Never asks for the permission: the plugin would, with a bare question
   * about badges, and the system lets an app ask once. The app asks for its
   * notifications with `PushNotificationsProvider`.
   */
  public override async set(count: number): Promise<void> {
    if (!this.isAvailable()) {
      return;
    }
    const plugin = this.getPlugin();
    if (count > 0 && (await plugin.checkPermissions()).display !== "granted") {
      return;
    }
    await plugin.set({ count });
  }
}
