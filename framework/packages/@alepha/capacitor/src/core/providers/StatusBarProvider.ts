/**
 * The system bars of a native shell, over `SystemBars` from `@capacitor/core`
 * (built in since Capacitor 8, edge to edge, and the source of the
 * `--safe-area-inset-*` CSS variables). A no-op on the web.
 *
 * `style` follows Capacitor's naming: `dark` is light content for a dark
 * background, `light` dark content for a light one, `default` follows the
 * system.
 */
export class StatusBarProvider {
  public async setStyle(_style: "light" | "dark" | "default") {}

  /**
   * Paints what shows behind the bars, in `#rrggbb`. Only an Android WebView
   * older than 140 needs it: it keeps the page between the bars, where a newer
   * one, and iOS, draw the page under them. {@link setStyle} undoes it, so the
   * colour comes second.
   */
  public async setColor(_color: string) {}

  public async show() {}

  public async hide() {}
}
