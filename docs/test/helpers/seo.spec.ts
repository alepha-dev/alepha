import { describe, expect, it } from "vitest";

import { BlogFeed } from "../../scripts/BlogFeed.ts";
import { getBlogArticles } from "../../src/components/blog/blogData.ts";
import { docs, docsHref, linkHref } from "../../src/config/docs.ts";
import {
  articleStructuredData,
  clipDescription,
  docDescription,
  docStructuredData,
  docTitle,
  isIndexable,
} from "../../src/helpers/seo.ts";

const SITE = "https://alepha.dev";

describe("seo", () => {
  describe("docTitle", () => {
    it("names the product of a Lore or a Bay page", () => {
      expect(
        docTitle({
          product: "lore",
          slug: "start-introduction",
          name: "Introduction",
        }),
      ).toBe("Introduction · Lore");
      expect(
        docTitle({
          product: "bay",
          slug: "guides-installation",
          name: "Installation",
        }),
      ).toBe("Installation · Bay");
    });

    it("names the shelf of a framework page that is not a guide", () => {
      expect(
        docTitle({
          product: "",
          slug: "cli-installation",
          name: "Installation",
        }),
      ).toBe("Installation · CLI");
      expect(
        docTitle({
          product: "",
          slug: "reference-primitives-$action",
          name: "$action",
        }),
      ).toBe("$action · Reference");
      expect(
        docTitle({
          product: "",
          slug: "guides-introduction",
          name: "Introduction",
        }),
      ).toBe("Introduction");
    });

    it("names a package by its import path", () => {
      expect(
        docTitle({
          product: "",
          slug: "packages-alepha-api-keys",
          name: "Keys",
        }),
      ).toBe("api/keys");
    });

    it("gives no two pages of the site the same title", () => {
      const titles = new Map<string, string>();
      const twice: string[] = [];
      for (const doc of docs) {
        const title = docTitle(doc);
        const first = titles.get(title);
        if (first) {
          twice.push(`${title}: ${first} and ${docsHref(doc)}`);
        }
        titles.set(title, docsHref(doc));
      }
      expect(twice).toEqual([]);
    });
  });

  describe("docDescription", () => {
    it("completes a short description with where the page comes from", () => {
      const description = docDescription({
        product: "",
        slug: "reference-primitives-$logger",
        name: "$logger",
        description: "Create a logger.",
      });
      expect(description).toBe(
        "Create a logger. Reference of the $logger primitive of Alepha, the full-stack TypeScript framework: options, examples and types.",
      );
    });

    it("leaves a description that is long enough as it is", () => {
      const own =
        "Install Bay on a Linux host in five steps: the binary, a systemd unit, a check, and granting a CI job the right to deploy.";
      expect(
        docDescription({
          product: "bay",
          slug: "guides-installation",
          name: "Installation",
          description: own,
        }),
      ).toBe(own);
    });

    it("does not say twice what the product is", () => {
      expect(
        docDescription({
          product: "",
          slug: "guides-introduction",
          name: "Introduction",
          description: "Alepha is a full-stack TypeScript application engine.",
        }),
      ).toBe(
        "Alepha is a full-stack TypeScript application engine. From the documentation of Alepha.",
      );
    });

    it("writes one for a page that has none", () => {
      expect(
        docDescription({
          product: "lore",
          slug: "plan-verify",
          name: "Verify",
        }),
      ).toMatch(/^Verify\. From the documentation of Lore/);
    });

    it("keeps every page of the site between 70 and 160 characters", () => {
      const outside = docs
        .map((doc) => [docsHref(doc), docDescription(doc).length] as const)
        .filter(([, length]) => length < 70 || length > 160);
      expect(outside).toEqual([]);
    });
  });

  describe("isIndexable", () => {
    it("keeps the provider reference pages out of search, and nothing else", () => {
      expect(
        isIndexable({ product: "", slug: "reference-providers-cliprovider" }),
      ).toBe(false);
      expect(
        isIndexable({ product: "", slug: "reference-primitives-$action" }),
      ).toBe(true);
      expect(isIndexable({ product: "", slug: "guides-introduction" })).toBe(
        true,
      );
      expect(
        isIndexable({ product: "lore", slug: "reference-providers-x" }),
      ).toBe(true);

      const hidden = docs.filter((doc) => !isIndexable(doc));
      expect(hidden.length).toBeGreaterThan(200);
      expect(
        hidden.every((doc) => doc.slug.startsWith("reference-providers-")),
      ).toBe(true);
    });
  });

  describe("clipDescription", () => {
    it("ends on a sentence when one falls late enough", () => {
      const text = `${"A sentence of words that runs on and on for a while. ".repeat(3)}And a last one that does not fit.`;
      const clipped = clipDescription(text);
      expect(clipped.length).toBeLessThanOrEqual(160);
      expect(clipped.endsWith("for a while.")).toBe(true);
    });

    it("ends on a word, with an ellipsis, otherwise", () => {
      const clipped = clipDescription("word ".repeat(60));
      expect(clipped.length).toBeLessThanOrEqual(160);
      expect(clipped.endsWith("word…")).toBe(true);
    });
  });

  describe("links", () => {
    it("writes a primitive page's link as the page is published", () => {
      expect(
        docsHref({ product: "", slug: "reference-primitives-$action" }),
      ).toBe("/docs/reference-primitives-%24action");
      expect(linkHref("/docs/reference-primitives-$action")).toBe(
        "/docs/reference-primitives-%24action",
      );
      expect(linkHref("/lore/docs/start-introduction")).toBe(
        "/lore/docs/start-introduction",
      );
    });
  });

  describe("structured data", () => {
    it("describes a doc page as an article of its product", () => {
      const doc = {
        product: "lore" as const,
        slug: "start-introduction",
        name: "Introduction",
        description: "Lore is an app.",
        lastModified: "2026-11-18T15:38:44+01:00",
      };
      const block = docStructuredData(SITE, doc, docsHref(doc));
      expect(typeof block).toBe("object");
      const data = JSON.parse((block as { content: string }).content);
      const [article, trail] = data["@graph"];
      expect(article["@type"]).toBe("TechArticle");
      expect(article.headline).toBe("Introduction · Lore");
      expect(article.dateModified).toBe("2026-11-18T15:38:44+01:00");
      expect(
        trail.itemListElement.map((it: { item: string }) => it.item),
      ).toEqual([
        "https://alepha.dev/",
        "https://alepha.dev/lore",
        "https://alepha.dev/lore/docs/start-introduction",
      ]);
    });

    it("describes a post with its date, its author and its picture", () => {
      const [article] = getBlogArticles();
      const block = articleStructuredData(SITE, article);
      const data = JSON.parse((block as { content: string }).content);
      const posting = data["@graph"][0];
      expect(posting["@type"]).toBe("BlogPosting");
      expect(posting.datePublished).toBe(article.date);
      expect(posting.author.name).toBe(article.author.name);
      expect(posting.image.startsWith(SITE)).toBe(true);
    });
  });

  describe("BlogFeed", () => {
    it("lists every post, newest first, with absolute links", () => {
      const articles = getBlogArticles();
      const feed = BlogFeed.render(articles, SITE);
      const links = [
        ...feed.matchAll(/<item>[\s\S]*?<link>(.*?)<\/link>/g),
      ].map((it) => it[1]);
      expect(links).toEqual(
        articles.map((article) => `${SITE}/blog/${article.slug}`),
      );
      // A feed is read away from the site: no link may be a bare path.
      expect(feed).not.toMatch(/href="\//);
      expect(feed).toContain(
        '<atom:link href="https://alepha.dev/blog/rss.xml"',
      );
    });

    it("escapes what a title could break", () => {
      const [article] = getBlogArticles();
      const feed = BlogFeed.render(
        [{ ...article, title: "Fish & <chips>", blocks: [] }],
        SITE,
      );
      expect(feed).toContain("<title>Fish &amp; &lt;chips&gt;</title>");
    });
  });
});
