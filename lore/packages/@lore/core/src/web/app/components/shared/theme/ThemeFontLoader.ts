/**
 * Loads the stylesheets of font families the page does not use, for the
 * Custom theme dialog: the faces of its preview, and those of a list of fonts
 * once it opens.
 *
 * Never taken away: a stylesheet of `@font-face` rules changes nothing until
 * a face is asked for, there are nine at most, and removing the one a theme
 * was just saved with would blink its text.
 */
export class ThemeFontLoader {
  protected static readonly loaded = new Set<string>();

  public static load(hrefs: readonly string[]): void {
    for (const href of hrefs) {
      if (ThemeFontLoader.loaded.has(href)) continue;
      ThemeFontLoader.loaded.add(href);
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = href;
      document.head.append(link);
    }
  }
}
