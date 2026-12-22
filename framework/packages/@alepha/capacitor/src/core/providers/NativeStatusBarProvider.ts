import {
  Capacitor,
  registerPlugin,
  SystemBars,
  SystemBarsStyle,
} from "@capacitor/core";

import { StatusBarProvider } from "./StatusBarProvider.ts";

/**
 * The status bar through Capacitor's own `SystemBars`.
 *
 * Its colour goes through this package's own Android plugin, `BarColor`.
 */
export class NativeStatusBarProvider extends StatusBarProvider {
  protected readonly barColor = registerPlugin<BarColorPlugin>("BarColor");

  public override async setStyle(style: "light" | "dark" | "default") {
    const styles = {
      light: SystemBarsStyle.Light,
      dark: SystemBarsStyle.Dark,
      default: SystemBarsStyle.Default,
    };
    await SystemBars.setStyle({ style: styles[style] });
  }

  public override async setColor(color: string) {
    // Absent on iOS, which needs none, and from a shell built before the
    // plugin, which a live update can hand this code to.
    if (Capacitor.isPluginAvailable("BarColor")) {
      await this.barColor.set({ color });
    }
  }

  public override async show() {
    await SystemBars.show();
  }

  public override async hide() {
    await SystemBars.hide();
  }
}

interface BarColorPlugin {
  set(options: { color: string }): Promise<void>;
}
