import { Capacitor } from "@capacitor/core";
import { $hook, $inject, Alepha } from "alepha";
import { $logger } from "alepha/logger";

import { SplashScreenProvider } from "../providers/SplashScreenProvider.ts";
import { StatusBarProvider } from "../providers/StatusBarProvider.ts";

/**
 * What makes a WebView feel like the platform's, inside the native shell only.
 *
 * - `<html data-native="ios|android">`, the hook for native-only CSS (the
 *   `@alepha/ui` stylesheet scopes its tap, callout and overscroll policy to
 *   it), so the same app served as a website keeps the browser's behavior;
 * - `viewport-fit=cover` on the viewport: the bundled shell declares it in its
 *   document already, a page served by `alepha capacitor dev` gets it here;
 * - the splash hides when the first screen settles (`react:boot:settled`),
 *   healthy or failed, never on a timer and never on bare `ready`, so a
 *   failure is on the screen rather than masked behind the splash;
 * - the status bar follows the theme: `class="dark"` on `<html>` (what
 *   `alepha/react/ui`'s `ColorScheme` toggles) asks for light content, and
 *   so does a page that paints itself dark through its own CSS, which says
 *   so with `color-scheme: dark` on `<html>`. On an Android WebView that keeps
 *   the page between the bars, they take the page's background colour.
 *
 * Registered by `AlephaCapacitor` inside the native shell only.
 */
export class NativeChrome {
  protected readonly log = $logger();
  protected readonly alepha = $inject(Alepha);
  protected readonly splash = $inject(SplashScreenProvider);
  protected readonly statusBar = $inject(StatusBarProvider);
  protected observer?: MutationObserver;

  /**
   * The last call to the bars: each one waits for it, or a colour sent while a
   * style is on its way would be overwritten by the one before.
   */
  protected bars: Promise<void> = Promise.resolve();

  protected readonly onConfigure = $hook({
    on: "configure",
    handler: () => {
      if (typeof document === "undefined") {
        return;
      }
      document.documentElement.dataset.native = this.platform();
      this.coverViewport();
    },
  });

  protected readonly onSettled = $hook({
    on: "react:boot:settled",
    handler: () => {
      this.splash
        .hide()
        .catch((error) => this.log.warn("Could not hide the splash", error));
    },
  });

  protected readonly onReady = $hook({
    on: "ready",
    handler: () => {
      this.followTheme();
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
   * The platform the shell runs on. A method so a spec can name one.
   */
  protected platform(): string {
    return Capacitor.getPlatform();
  }

  protected coverViewport(): void {
    const meta = document.querySelector<HTMLMetaElement>(
      'meta[name="viewport"]',
    );
    if (!meta) {
      return;
    }
    const content = meta.getAttribute("content") ?? "";
    if (!/viewport-fit\s*=/.test(content)) {
      meta.setAttribute(
        "content",
        content ? `${content}, viewport-fit=cover` : "viewport-fit=cover",
      );
    }
  }

  protected followTheme(): void {
    if (typeof document === "undefined" || this.observer) {
      return;
    }
    const root = document.documentElement;
    let style: "light" | "dark" | undefined;
    let color: string | undefined;
    const apply = () => {
      const previous = { style, color };
      style = this.isDark(root) ? "dark" : "light";
      color = this.pageColor() ?? color;
      if (style !== previous.style) {
        this.applyBars(style, color);
      } else if (color !== previous.color) {
        this.applyBars(undefined, color);
      }
    };
    apply();
    this.observer = new MutationObserver(apply);
    this.observer.observe(root, {
      attributes: true,
      attributeFilter: ["class", "style"],
    });
  }

  /**
   * The style, then the colour: Android repaints the bars from the phone's
   * theme each time a style is set.
   */
  protected applyBars(
    style: "light" | "dark" | undefined,
    color: string | undefined,
  ): void {
    if (style) {
      this.bars = this.bars
        .then(() => this.statusBar.setStyle(style))
        .catch((error) =>
          this.log.warn("Could not set the status bar style", error),
        );
    }
    if (color) {
      this.bars = this.bars
        .then(() => this.statusBar.setColor(color))
        .catch((error) =>
          this.log.warn("Could not set the status bar color", error),
        );
    }
  }

  /**
   * What the page is painted on, front to back: the first of these with an
   * opaque background gives the bars their colour. A method so an app that
   * covers its page can put the cover first.
   */
  protected surfaces(): Array<Element | null> {
    return [
      document.getElementById("root"),
      document.body,
      document.documentElement,
    ];
  }

  /**
   * The page's background colour in `#rrggbb`, on Android only: nowhere else
   * does the page stop at the bars.
   */
  protected pageColor(): string | undefined {
    if (this.platform() !== "android") {
      return undefined;
    }
    for (const surface of this.surfaces()) {
      const color =
        surface && this.toHex(getComputedStyle(surface).backgroundColor);
      if (color) {
        return color;
      }
    }
    return undefined;
  }

  /**
   * `#rrggbb`, which is all Android reads: a theme's colour is often an
   * `oklch()`, so the browser draws it and says what it drew. Undefined when
   * it lets something through.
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

  /**
   * Whether the page is dark: the theme's `dark` class, or a computed
   * `color-scheme` that only allows dark. `light dark` lets the page follow
   * the device, so it says nothing about what is painted.
   */
  protected isDark(root: HTMLElement): boolean {
    if (root.classList.contains("dark")) {
      return true;
    }
    const scheme = getComputedStyle(root)
      .getPropertyValue("color-scheme")
      .trim();
    return /^(only\s+)?dark$/.test(scheme);
  }
}
