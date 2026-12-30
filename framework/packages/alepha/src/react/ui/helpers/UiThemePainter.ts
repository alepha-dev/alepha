import type { UiTheme } from "../schemas/uiThemeSchema.ts";

/**
 * Puts a theme on the document: its class, its own tokens, its marks and its
 * font stylesheets. What `<ColorScheme/>` calls.
 *
 * ⚠️ The boot script of `UiPersistence` does the same on the first frame, as
 * text that cannot import this class: a rule changed here changes there. Both
 * leave the same trace, so painting over what the boot script painted changes
 * nothing on screen.
 */
export class UiThemePainter {
  /**
   * The `<html>` attribute of a custom theme. Its value lists the tokens set
   * inline, which is how the next theme removes exactly those: the `style`
   * attribute holds other things (`--alepha-sidebar-width`).
   */
  public static readonly CUSTOM_ATTRIBUTE = "data-theme-custom";

  /**
   * The id of the `<link>` holding a theme's `fontHref`.
   */
  public static readonly FONT_LINK_ID = "alepha-theme-fonts";

  /**
   * The attribute of the `<link>`s holding a theme's `fontHrefs`.
   */
  public static readonly FONT_ATTRIBUTE = "data-alepha-theme-font";

  /**
   * A token name, and nothing else a `style` could hold.
   */
  protected static readonly TOKEN = /^--[\w-]+$/;

  /**
   * The tokens the colour-blind palette sets (`:root.cvd` in `@alepha/ui`'s
   * `styles.css`). It wins over every theme, and an inline value would beat
   * it, so a custom theme leaves them alone while it is on.
   */
  protected static readonly VISION_TOKEN =
    /^--(success|warning|danger|chart|series)(-|$)/;

  /**
   * A path on this site: no scheme, no host.
   */
  protected static readonly SITE_PATH = /^\/(?![/\\])[\w\-./?=&%~@+,]*$/;

  /**
   * @param id the selected theme's id, which names the class of a theme the
   *   list does not hold
   */
  public static paintClass(id: string, theme: UiTheme | undefined): void {
    const root = document.documentElement;
    const name = theme?.base ?? id;
    const next = name && name !== "default" ? `theme-${name}` : undefined;
    for (const it of root.className.split(/\s+/)) {
      if (it.startsWith("theme-") && it !== next) root.classList.remove(it);
    }
    if (next) root.classList.add(next);
  }

  /**
   * Sets the tokens of the resolved mode, and takes away the ones the last
   * theme or the last mode had set.
   */
  public static paintTokens(
    theme: UiTheme | undefined,
    mode: "light" | "dark",
    vision: "normal" | "cvd",
  ): void {
    const root = document.documentElement;
    const tokens = Object.entries(
      (theme?.base && theme.tokens?.[mode]) || {},
    ).filter(
      ([name]) =>
        UiThemePainter.TOKEN.test(name) &&
        !(vision === "cvd" && UiThemePainter.VISION_TOKEN.test(name)),
    );
    const names = new Set(tokens.map(([name]) => name));
    const before = root.getAttribute(UiThemePainter.CUSTOM_ATTRIBUTE) ?? "";
    for (const name of before.split(" ")) {
      if (name && !names.has(name)) root.style.removeProperty(name);
    }
    for (const [name, value] of tokens) root.style.setProperty(name, value);
    if (theme?.base) {
      root.setAttribute(UiThemePainter.CUSTOM_ATTRIBUTE, [...names].join(" "));
    } else {
      root.removeAttribute(UiThemePainter.CUSTOM_ATTRIBUTE);
    }
  }

  /**
   * Marks what the theme turns off, for the app's CSS.
   */
  public static paintMarks(theme: UiTheme | undefined): void {
    const root = document.documentElement;
    const mark = (name: string, off: boolean) =>
      off ? root.setAttribute(name, "off") : root.removeAttribute(name);
    mark("data-theme-texture", theme?.texture === false);
    mark("data-theme-glow", theme?.glow === false);
    mark("data-theme-sheen", theme?.sheen === false);
  }

  /**
   * Loads the theme's font stylesheets and drops the last theme's.
   */
  public static paintFonts(theme: UiTheme | undefined): void {
    UiThemePainter.paintFontLink(UiThemePainter.fontHref(theme));
    const wanted = new Set(
      (theme?.fontHrefs ?? []).filter((it) =>
        UiThemePainter.SITE_PATH.test(it),
      ),
    );
    const links = document.querySelectorAll(
      `link[${UiThemePainter.FONT_ATTRIBUTE}]`,
    );
    for (const link of links) {
      // Deleted once found, so a second link to one stylesheet goes too.
      if (!wanted.delete(link.getAttribute("href") ?? "")) link.remove();
    }
    for (const href of wanted) {
      UiThemePainter.link(href).setAttribute(UiThemePainter.FONT_ATTRIBUTE, "");
    }
  }

  /**
   * A theme the app declares may load its font from anywhere, one a user
   * made from this site only.
   */
  protected static fontHref(theme: UiTheme | undefined): string | undefined {
    const href = theme?.fontHref;
    return theme?.base && href && !UiThemePainter.SITE_PATH.test(href)
      ? undefined
      : href;
  }

  protected static paintFontLink(href: string | undefined): void {
    const existing = document.getElementById(UiThemePainter.FONT_LINK_ID);
    if (href && existing?.getAttribute("href") === href) {
      return;
    }
    existing?.remove();
    if (href) {
      UiThemePainter.link(href).id = UiThemePainter.FONT_LINK_ID;
    }
  }

  protected static link(href: string): HTMLLinkElement {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = href;
    document.head.appendChild(link);
    return link;
  }
}
