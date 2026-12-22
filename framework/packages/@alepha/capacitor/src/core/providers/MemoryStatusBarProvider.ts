import { StatusBarProvider } from "./StatusBarProvider.ts";

/**
 * Records what a spec asked of the status bar.
 */
export class MemoryStatusBarProvider extends StatusBarProvider {
  public style?: "light" | "dark" | "default";
  public color?: string;
  public visible = true;

  public override async setStyle(style: "light" | "dark" | "default") {
    this.style = style;
    // As on Android, where a style repaints the bars from the phone's theme.
    this.color = undefined;
  }

  public override async setColor(color: string) {
    this.color = color;
  }

  public override async show() {
    this.visible = true;
  }

  public override async hide() {
    this.visible = false;
  }
}
