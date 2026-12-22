import { CardFormat } from "../../../../schemas/cards/CardFormat.ts";

/**
 * The document a mockup's frame draws (#Q5989): the bot's page, with a
 * content policy ahead of it and Lore's theme as CSS variables.
 *
 * ⚠️ Two walls, and neither trusts the page. The frame's empty `sandbox`
 * gives it an opaque origin, no script, no form and no popup; this policy
 * lets nothing load but inline styles and `data:` images. What `clean` takes
 * off is only what those two leave: a link's click, which would load a
 * remote page inside the frame, and the tags that reach for a host before
 * any policy is asked.
 */
export class CardDesignDocument {
  public static readonly POLICY =
    "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'";

  /**
   * Tags with no use in a still picture.
   */
  protected static readonly DROPPED =
    "script, link, meta, base, iframe, frame, object, embed, template";

  /**
   * Lore's theme as the page `root` belongs to shows it now.
   */
  public static themeOf(root: HTMLElement): Record<string, string> {
    const style = getComputedStyle(root);
    const theme: Record<string, string> = {};
    for (const name of CardFormat.DESIGN_TOKENS) {
      const value = style.getPropertyValue(`--${name}`).trim();
      if (value) theme[name] = value;
    }
    return theme;
  }

  /**
   * The whole document, for `srcDoc`. `html` is a fragment or a full page:
   * its `<html>` and `<body>` attributes and its styles are kept.
   */
  public static of(options: {
    html: string;
    theme: Record<string, string>;
    dark: boolean;
  }): string {
    const page = new DOMParser().parseFromString(options.html, "text/html");
    CardDesignDocument.clean(page);
    const policy = page.createElement("meta");
    policy.setAttribute("http-equiv", "Content-Security-Policy");
    policy.setAttribute("content", CardDesignDocument.POLICY);
    const charset = page.createElement("meta");
    charset.setAttribute("charset", "utf-8");
    const viewport = page.createElement("meta");
    viewport.setAttribute("name", "viewport");
    viewport.setAttribute("content", "width=device-width, initial-scale=1");
    const style = page.createElement("style");
    style.textContent = CardDesignDocument.styles(options.theme, options.dark);
    page.head.prepend(policy, charset, viewport, style);
    page.documentElement.classList.toggle("dark", options.dark);
    return `<!doctype html>${page.documentElement.outerHTML}`;
  }

  protected static clean(page: Document): void {
    for (const element of page.querySelectorAll(CardDesignDocument.DROPPED)) {
      element.remove();
    }
    // An SVG's link too, whose `href` may carry a prefix.
    for (const link of page.querySelectorAll("a, area")) {
      for (const name of link.getAttributeNames()) {
        if (/(^|:)href$/i.test(name) || name === "ping") {
          link.removeAttribute(name);
        }
      }
    }
  }

  protected static styles(
    theme: Record<string, string>,
    dark: boolean,
  ): string {
    const variables = Object.entries(theme)
      .map(([name, value]) => `--${name}:${value};`)
      .join("");
    return [
      `:root{color-scheme:${dark ? "dark" : "light"};${variables}}`,
      "*,::before,::after{box-sizing:border-box}",
      "body{margin:0;background:var(--background);color:var(--foreground);font-family:var(--font-sans),system-ui,sans-serif;font-size:14px;line-height:1.5}",
    ].join("\n");
  }
}
