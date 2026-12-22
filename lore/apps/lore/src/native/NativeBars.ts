import { Capacitor, registerPlugin } from "@capacitor/core";
import { $hook } from "alepha";
import { $logger } from "alepha/logger";

/**
 * The Android system bars take the page's colour (#Q6072).
 *
 * A WebView older than 140 keeps the page between the bars, so what shows
 * behind them is the window, not the page. `BarColorPlugin` (Android) paints
 * it; a newer WebView, and iOS, draw the page under the bars and need nothing.
 *
 * `NativeChrome` keeps the clock and icons readable over it.
 */
export class NativeBars {
  protected readonly log = $logger();
  protected readonly plugin = registerPlugin<BarColorPlugin>("BarColor");
  protected observer?: MutationObserver;
  protected painted?: string;

  protected readonly onReady = $hook({
    on: "ready",
    // After `NativeChrome`: Capacitor repaints the bars from the theme each
    // time a style is set, so the colour has to come second.
    priority: "last",
    handler: () => {
      if (this.platform() !== "android") {
        return;
      }
      this.paint();
      this.observer = new MutationObserver(() => this.paint());
      this.observer.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["class", "style"],
      });
    },
  });

  protected readonly onStop = $hook({
    on: "stop",
    handler: () => {
      this.observer?.disconnect();
      this.observer = undefined;
    },
  });

  protected platform(): string {
    return Capacitor.getPlatform();
  }

  protected paint(): void {
    const page =
      document.querySelector(".lore-stage") ?? document.getElementById("root");
    const color = page && this.toHex(getComputedStyle(page).backgroundColor);
    if (!color || color === this.painted) {
      return;
    }
    this.painted = color;
    this.setColor(color).catch((error) =>
      this.log.warn("Could not paint the system bars", error),
    );
  }

  protected setColor(color: string): Promise<void> {
    return this.plugin.set({ color });
  }

  /**
   * `#rrggbb`, which is all Android reads: a theme's colour is an `oklch()`,
   * so the browser draws it and says what it drew.
   */
  protected toHex(color: string): string | undefined {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext("2d");
    if (!context) {
      return undefined;
    }
    context.fillStyle = color;
    context.fillRect(0, 0, 1, 1);
    const [red, green, blue, alpha] = context.getImageData(0, 0, 1, 1).data;
    if (alpha !== 255) {
      return undefined;
    }
    return `#${[red, green, blue]
      .map((channel) => channel.toString(16).padStart(2, "0"))
      .join("")}`;
  }
}

interface BarColorPlugin {
  set(options: { color: string }): Promise<void>;
}
