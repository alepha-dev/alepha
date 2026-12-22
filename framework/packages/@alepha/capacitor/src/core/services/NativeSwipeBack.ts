import { Capacitor, registerPlugin } from "@capacitor/core";
import { $hook } from "alepha";
import { $logger } from "alepha/logger";

/**
 * Pauses the iOS edge swipe while a dialog, a sheet or a menu is open: the
 * swipe would change the page behind it and leave it standing there.
 *
 * Registered by `AlephaCapacitor` inside the native shell only.
 */
export class NativeSwipeBack {
  protected readonly log = $logger();
  protected readonly plugin = registerPlugin<SwipeBackPlugin>("SwipeBack");
  protected observer?: MutationObserver;
  protected enabled = true;

  protected readonly onReady = $hook({
    on: "ready",
    handler: () => {
      if (typeof document === "undefined" || !this.available()) {
        return;
      }
      this.observer = new MutationObserver(() => this.follow());
      this.observer.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["role", "data-closed"],
      });
      this.follow();
    },
  });

  protected readonly onStop = $hook({
    on: "stop",
    handler: () => {
      this.observer?.disconnect();
      this.observer = undefined;
    },
  });

  /**
   * False on Android, which has its own back gesture, and in a shell built
   * before the plugin, which a live update can hand this code to.
   */
  protected available(): boolean {
    return Capacitor.isPluginAvailable("SwipeBack");
  }

  /**
   * Whether something covers the page. One on its way out no longer does.
   */
  protected covered(): boolean {
    return Boolean(
      document.querySelector(
        ':is([role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]):not([data-closed])',
      ),
    );
  }

  protected follow(): void {
    const enabled = !this.covered();
    if (enabled === this.enabled) {
      return;
    }
    this.enabled = enabled;
    this.set(enabled).catch((error) =>
      this.log.warn("Could not set the swipe back", error),
    );
  }

  protected async set(enabled: boolean): Promise<void> {
    await this.plugin.set({ enabled });
  }
}

interface SwipeBackPlugin {
  set(options: { enabled: boolean }): Promise<void>;
}
