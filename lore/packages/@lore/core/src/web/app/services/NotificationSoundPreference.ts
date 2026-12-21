import { $inject, Alepha } from "alepha";

import { notificationSoundAtom } from "../atoms/notificationSoundAtom.ts";

/**
 * The notification sound switch of this browser (#Q5651), kept in
 * `localStorage` under one key, `"0"` for off: a device decides whether it
 * may make noise, so the setting never follows the account.
 *
 * {@link load} reads it into {@link notificationSoundAtom} and follows the
 * `storage` event, so a switch flipped in one tab silences the others.
 * Everything is guarded: on the server, and in a browser whose storage is
 * disabled, the sound stays on and nothing throws.
 */
export class NotificationSoundPreference {
  public static readonly KEY = "lore:notification-sound";

  protected readonly alepha = $inject(Alepha);
  protected listening = false;

  protected readonly onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === NotificationSoundPreference.KEY) {
      this.alepha.store.set(notificationSoundAtom, { enabled: this.read() });
    }
  };

  /**
   * Read the stored switch into the atom, once, and follow other tabs.
   */
  public load(): void {
    if (!this.alepha.isBrowser() || this.listening) {
      return;
    }
    this.listening = true;
    this.alepha.store.set(notificationSoundAtom, { enabled: this.read() });
    window.addEventListener("storage", this.onStorage);
  }

  /**
   * Switch the sound on or off for this browser.
   */
  public set(enabled: boolean): void {
    this.alepha.store.set(notificationSoundAtom, { enabled });
    if (!this.alepha.isBrowser()) {
      return;
    }
    try {
      if (enabled) {
        window.localStorage.removeItem(NotificationSoundPreference.KEY);
      } else {
        window.localStorage.setItem(NotificationSoundPreference.KEY, "0");
      }
    } catch {
      // Storage disabled: the switch holds for this tab only.
    }
  }

  protected read(): boolean {
    try {
      return (
        window.localStorage.getItem(NotificationSoundPreference.KEY) !== "0"
      );
    } catch {
      return true;
    }
  }
}
