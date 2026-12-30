import { $inject, Alepha } from "alepha";
import { $logger } from "alepha/logger";

import {
  type UiStoredTheme,
  uiStoredThemeSchema,
} from "../schemas/uiStoredThemeSchema.ts";

/**
 * This browser's copy of the active custom theme, in one `localStorage`
 * entry.
 *
 * The boot script (`UiPersistence`) paints it on the first frame, and
 * `<ColorScheme/>` keeps it on screen while `uiThemeListAtom` does not hold
 * the selected theme yet: an app reads a user's themes from its server, after
 * the page has loaded.
 *
 * The app writes it when a custom theme is selected or changed, and clears it
 * when it goes, the user signs out, or `read()` names another user. It is a
 * copy, never the source: what does not validate reads as nothing.
 */
export class UiThemeStorage {
  /**
   * The `localStorage` key. ⚠️ The boot script reads it by this name.
   */
  public static readonly KEY = "alepha-ui-theme";

  protected readonly alepha = $inject(Alepha);
  protected readonly log = $logger();

  /**
   * The copy, or `undefined` when there is none or it is malformed.
   */
  public read(): UiStoredTheme | undefined {
    try {
      const raw = this.storage()?.getItem(UiThemeStorage.KEY);
      if (!raw) {
        return undefined;
      }
      const parsed = uiStoredThemeSchema.safeParse(JSON.parse(raw));
      return parsed.success ? parsed.data : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Keep `stored` as the theme this browser paints first.
   */
  public write(stored: UiStoredTheme): void {
    try {
      this.storage()?.setItem(UiThemeStorage.KEY, JSON.stringify(stored));
    } catch (error) {
      this.log.warn("The custom theme could not be kept", error);
    }
  }

  /**
   * Forget the copy.
   */
  public clear(): void {
    try {
      this.storage()?.removeItem(UiThemeStorage.KEY);
    } catch {
      // Storage refused (private mode, a sandboxed frame): nothing was kept.
    }
  }

  protected storage(): Storage | undefined {
    return this.alepha.isBrowser() && typeof localStorage !== "undefined"
      ? localStorage
      : undefined;
  }
}
