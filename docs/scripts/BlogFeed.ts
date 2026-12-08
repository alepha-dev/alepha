import type {
  BlogArticle,
  BlogBlock,
} from "../src/components/blog/blogData.ts";

/**
 * The blog as an RSS 2.0 feed: what a reader's feed app, and a search
 * engine looking for new posts, subscribe to. Written by `gen:llms` to
 * `/blog/rss.xml`, beside the other files generated after a build.
 *
 * A post's text blocks go in `content:encoded`; its pictures, charts and
 * terminals stay on the page, which the item links to.
 */
export class BlogFeed {
  public static readonly PATH = "/blog/rss.xml";

  public static render(articles: BlogArticle[], site: string): string {
    const items = articles.map((article) => BlogFeed.item(article, site));
    const newest = articles[0]?.date;
    return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <channel>
    <title>Alepha Blog</title>
    <link>${site}/blog</link>
    <description>Technical posts about Alepha, and announcements of releases and new features.</description>
    <language>en</language>
    <atom:link href="${site}${BlogFeed.PATH}" rel="self" type="application/rss+xml"/>${
      newest
        ? `\n    <lastBuildDate>${BlogFeed.date(newest)}</lastBuildDate>`
        : ""
    }
${items.join("\n")}
  </channel>
</rss>
`;
  }

  protected static item(article: BlogArticle, site: string): string {
    const url = `${site}/blog/${article.slug}`;
    const body = article.blocks
      .map((block) => BlogFeed.block(block, site))
      .filter(Boolean)
      .join("");
    return `    <item>
      <title>${BlogFeed.escape(article.title)}</title>
      <link>${url}</link>
      <guid isPermaLink="true">${url}</guid>
      <pubDate>${BlogFeed.date(article.date)}</pubDate>
      <dc:creator>${BlogFeed.escape(article.author.name)}</dc:creator>
      <category>${BlogFeed.escape(article.tag)}</category>
      <description>${BlogFeed.escape(article.excerpt)}</description>
      <content:encoded><![CDATA[${body.replaceAll("]]>", "]]]]><![CDATA[>")}]]></content:encoded>
    </item>`;
  }

  /** One text block as HTML; anything else is left to the page. */
  protected static block(block: BlogBlock, site: string): string {
    switch (block.type) {
      case "p":
        return `<p>${BlogFeed.inline(block.text, site)}</p>`;
      case "h2":
        return `<h2>${BlogFeed.inline(block.text, site)}</h2>`;
      case "h3":
        return `<h3>${BlogFeed.inline(block.text, site)}</h3>`;
      case "list":
        return `<ul>${block.items.map((item) => `<li>${BlogFeed.inline(item, site)}</li>`).join("")}</ul>`;
      case "quote":
        return `<blockquote><p>${BlogFeed.inline(block.text, site)}</p><p>${BlogFeed.escape(block.by)}</p></blockquote>`;
      case "note":
        return `<blockquote><p><strong>${BlogFeed.escape(block.label ?? "Note")}:</strong> ${BlogFeed.inline(block.text, site)}</p></blockquote>`;
      case "image":
        return `<p><img src="${site}${block.src}" alt="${BlogFeed.escape(block.alt)}"/></p>`;
      default:
        return "";
    }
  }

  /**
   * A text block's inline marks: `code` spans and `[label](href)` links, a
   * site path made absolute, since a feed is read away from the site.
   */
  protected static inline(text: string, site: string): string {
    return BlogFeed.escape(text)
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(
        /\[([^\]]+)\]\(([^)\s]+)\)/g,
        (_, label: string, href: string) =>
          `<a href="${href.startsWith("/") ? site : ""}${href}">${label}</a>`,
      );
  }

  /** RFC 822, as RSS asks: a post's day, at midnight UTC. */
  protected static date(day: string): string {
    return new Date(`${day}T00:00:00Z`).toUTCString();
  }

  protected static escape(text: string): string {
    return text
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  }
}
