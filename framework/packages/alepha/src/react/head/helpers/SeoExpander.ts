import type { Head, HeadMeta } from "../interfaces/Head.ts";

/**
 * Expands Head configuration into SEO meta tags.
 *
 * Generates:
 * - `<meta name="description">` from head.description
 * - `<link rel="canonical">`, `og:url` and `twitter:url` from head.url
 * - `<meta property="og:*">` OpenGraph tags
 * - `<meta name="twitter:*">` Twitter Card tags
 *
 * `twitter:card` is `summary_large_image` for a head with an image and
 * `summary` for one without, unless `twitter.card` says. The `summary` of a
 * head with no image is a fallback (see `isFallbackCard`): it yields to the
 * card of a head before it, so a page that sets a title and a description
 * keeps the large card its site declared.
 *
 * A head that sets nothing but `title` expands to nothing. A social title
 * written from `title` is remembered as derived (see `isDerivedTitle`), so a
 * later head's title can replace it; one set through `og.title` or
 * `twitter.title` is the author's and stays.
 *
 * @example
 * ```ts
 * class Preview {
 *   seo = $inject(SeoExpander);
 *
 *   tags() {
 *     return this.seo.expand({
 *       title: "My App",
 *       description: "Build amazing apps",
 *       image: "https://example.com/og.png",
 *       url: "https://example.com/",
 *     });
 *   }
 * }
 * ```
 */
export class SeoExpander {
  /**
   * The `og:title` and `twitter:title` tags this expander wrote from a head's
   * `title`, for want of an `og.title` or a `twitter.title`. Kept beside the
   * tags, never on them, so nothing renders or serializes it.
   */
  protected readonly derivedTitles = new WeakSet<HeadMeta>();

  /**
   * Whether a social title tag follows the page title: it was written from a
   * `title`, not set through `og.title`, `twitter.title` or a `meta` entry.
   */
  public isDerivedTitle(meta: HeadMeta): boolean {
    return this.derivedTitles.has(meta);
  }

  /**
   * The same tag with another title, still one that follows the page title.
   */
  public retitle(meta: HeadMeta, title: string): HeadMeta {
    const next = { ...meta, content: title };
    this.derivedTitles.add(next);
    return next;
  }

  /**
   * The `twitter:card` tags this expander wrote as `summary` only because
   * the head they come from names no image and no card of its own.
   */
  protected readonly fallbackCards = new WeakSet<HeadMeta>();

  /**
   * Whether a `twitter:card` is the fallback of a head with no image: a
   * guess, which must not replace the card a head before it decided on.
   */
  public isFallbackCard(meta: HeadMeta): boolean {
    return this.fallbackCards.has(meta);
  }

  public expand(head: Head): {
    meta: HeadMeta[];
    link: Array<{ rel: string; href: string }>;
  } {
    const meta: HeadMeta[] = [];
    const link: Array<{ rel: string; href: string }> = [];

    // Only expand SEO if there's meaningful content beyond just title
    const hasSeoContent =
      head.description ||
      head.image ||
      head.url ||
      head.siteName ||
      head.locale ||
      head.type ||
      head.og ||
      head.twitter;

    if (!hasSeoContent) {
      return { meta, link };
    }

    // Base description
    if (head.description) {
      meta.push({ name: "description", content: head.description });
    }

    // Canonical URL
    if (head.url) {
      link.push({ rel: "canonical", href: head.url });
    }

    // OpenGraph tags
    this.expandOpenGraph(head, meta);

    // Twitter Card tags
    this.expandTwitter(head, meta);

    return { meta, link };
  }

  protected expandOpenGraph(head: Head, meta: HeadMeta[]): void {
    const ogTitle = head.og?.title ?? head.title;
    const ogDescription = head.og?.description ?? head.description;
    const ogImage = head.og?.image ?? head.image;

    if (head.type || ogTitle) {
      meta.push({ property: "og:type", content: head.type ?? "website" });
    }
    if (head.url) {
      meta.push({ property: "og:url", content: head.url });
    }
    if (ogTitle) {
      const tag: HeadMeta = { property: "og:title", content: ogTitle };
      if (head.og?.title === undefined) {
        this.derivedTitles.add(tag);
      }
      meta.push(tag);
    }
    if (ogDescription) {
      meta.push({ property: "og:description", content: ogDescription });
    }
    if (ogImage) {
      meta.push({ property: "og:image", content: ogImage });
      if (head.imageWidth) {
        meta.push({
          property: "og:image:width",
          content: String(head.imageWidth),
        });
      }
      if (head.imageHeight) {
        meta.push({
          property: "og:image:height",
          content: String(head.imageHeight),
        });
      }
      if (head.imageAlt) {
        meta.push({ property: "og:image:alt", content: head.imageAlt });
      }
    }
    if (head.siteName) {
      meta.push({ property: "og:site_name", content: head.siteName });
    }
    if (head.locale) {
      meta.push({ property: "og:locale", content: head.locale });
    }
  }

  protected expandTwitter(head: Head, meta: HeadMeta[]): void {
    const twitterTitle = head.twitter?.title ?? head.title;
    const twitterDescription = head.twitter?.description ?? head.description;
    const twitterImage = head.twitter?.image ?? head.image;

    if (head.twitter?.card || twitterTitle || twitterImage) {
      const tag: HeadMeta = {
        name: "twitter:card",
        content:
          head.twitter?.card ??
          (twitterImage ? "summary_large_image" : "summary"),
      };
      if (!head.twitter?.card && !twitterImage) {
        this.fallbackCards.add(tag);
      }
      meta.push(tag);
    }
    if (head.url) {
      meta.push({ name: "twitter:url", content: head.url });
    }
    if (twitterTitle) {
      const tag: HeadMeta = { name: "twitter:title", content: twitterTitle };
      if (head.twitter?.title === undefined) {
        this.derivedTitles.add(tag);
      }
      meta.push(tag);
    }
    if (twitterDescription) {
      meta.push({ name: "twitter:description", content: twitterDescription });
    }
    if (twitterImage) {
      meta.push({ name: "twitter:image", content: twitterImage });
      if (head.imageAlt) {
        meta.push({ name: "twitter:image:alt", content: head.imageAlt });
      }
    }
    if (head.twitter?.site) {
      meta.push({ name: "twitter:site", content: head.twitter.site });
    }
    if (head.twitter?.creator) {
      meta.push({ name: "twitter:creator", content: head.twitter.creator });
    }
  }
}
