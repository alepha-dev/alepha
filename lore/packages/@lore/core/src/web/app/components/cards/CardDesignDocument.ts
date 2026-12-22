import { CardFormat } from "../../../../schemas/cards/CardFormat.ts";

/**
 * The document a mockup's frame draws (#Q5989): the bot's page, with a
 * content policy ahead of it and Lore's theme as CSS variables.
 *
 * ⚠️ Two walls, and neither trusts the page. The frame's empty `sandbox`
 * gives it an opaque origin, no script, no form and no popup; this policy
 * lets nothing load but inline styles and `data:` images. What `clean` takes
 * off is only what those two leave: a link's click, which would load a
 * remote page inside the frame, whether the page wrote the link or an SVG
 * animation sets it later, and the tags that reach for a host before any
 * policy is asked.
 */
export class CardDesignDocument {
  public static readonly POLICY =
    "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'";

  /**
   * Tags with no use in a still picture.
   */
  protected static readonly DROPPED =
    "script, link, meta, base, iframe, frame, object, embed, template, set, animate, animateMotion, animateTransform";

  /**
   * How often a page is read back before it is given up as one that never
   * settles.
   */
  protected static readonly ROUNDS = 5;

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
    const page = CardDesignDocument.parse(options.html);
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
    return CardDesignDocument.write(page);
  }

  protected static write(page: Document): string {
    return `<!doctype html>${page.documentElement.outerHTML}`;
  }

  /**
   * The page, cleaned as the frame will read it. The frame parses what is
   * written here, and a parser may move elements as it reads: text of the
   * first parse can be a link in the second. An empty page when it still
   * changes after {@link ROUNDS}.
   */
  protected static parse(html: string): Document {
    const parser = new DOMParser();
    let page = parser.parseFromString(html, "text/html");
    CardDesignDocument.clean(page);
    for (let round = 0; round < CardDesignDocument.ROUNDS; round++) {
      const again = parser.parseFromString(
        CardDesignDocument.write(page),
        "text/html",
      );
      if (!CardDesignDocument.clean(again)) return page;
      page = again;
    }
    return parser.parseFromString("", "text/html");
  }

  /**
   * Takes off the dropped tags and every address but an image's own data and
   * a reference inside the page, and says whether there was any.
   */
  protected static clean(page: Document): boolean {
    let cleaned = false;
    for (const element of page.querySelectorAll(CardDesignDocument.DROPPED)) {
      element.remove();
      cleaned = true;
    }
    for (const element of page.querySelectorAll("*")) {
      const link = /^(a|area)$/i.test(element.localName);
      const image = /^(image|feImage)$/i.test(element.localName);
      for (const name of element.getAttributeNames()) {
        // An SVG's `href` may carry a prefix, and MathML's sits on any tag.
        const address = /(^|:)href$/i.test(name);
        if (!address && name !== "ping") continue;
        const value = element.getAttribute(name) ?? "";
        if (address && !link && /^\s*#/.test(value)) continue;
        if (address && image && /^\s*data:image\//i.test(value)) continue;
        element.removeAttribute(name);
        cleaned = true;
      }
    }
    return cleaned;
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
