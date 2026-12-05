import type { Head } from "alepha/react/head";

import type { BlogArticle } from "../components/blog/blogData.ts";
import type { DocProduct } from "../config/docs.ts";

/**
 * What a search engine reads of a page beyond its text: its title, its
 * description and its structured data. Kept apart from the router, as plain
 * functions of the page's data, so each rule can be read and tested alone.
 */

/** What a doc page's head is built from: a row of the generated `docs`. */
export interface SeoDoc {
  product: DocProduct;
  slug: string;
  name: string;
  description?: string;
  /** The last commit on the page's file; `null` for a file git never saw. */
  lastModified?: string | null;
}

const PRODUCT = {
  "": { name: "Framework", path: "/framework" },
  lore: { name: "Lore", path: "/lore" },
  bay: { name: "Bay", path: "/bay" },
} as const;

const REPOSITORY = "https://github.com/alepha-dev/alepha";

/** Google cuts a description near 160 characters; under 70 it writes its own. */
const DESCRIPTION_MAX = 160;
const DESCRIPTION_ENOUGH = 110;

/**
 * Which shelf of the documentation a page sits on, from its slug: the first
 * segment is the folder (`guides`, `cli`, `reference`, `packages`), and the
 * reference names its kind next.
 */
const shelfOf = (doc: SeoDoc) => {
  if (doc.product) return doc.product;
  if (doc.slug.startsWith("reference-primitives-")) return "primitive";
  if (doc.slug.startsWith("reference-providers-")) return "provider";
  if (doc.slug.startsWith("reference-")) return "reference";
  if (doc.slug.startsWith("packages-")) return "package";
  if (doc.slug.startsWith("cli-")) return "cli";
  return "guide";
};

/**
 * Whether a doc page is offered to search engines.
 *
 * A provider's reference page is its name, one sentence and a signature:
 * some sixty words of its own under a sidebar of eight hundred. There are
 * over two hundred of them, Google crawled them and indexed none, and every
 * visit it spent there was one it did not spend on a guide. They stay on the
 * site, linked and readable; they are marked `noindex` and left out of the
 * sitemap.
 */
export const isIndexable = (doc: { slug: string; product: DocProduct }) =>
  doc.product !== "" || !doc.slug.startsWith("reference-providers-");

/**
 * A package page is named by its import path, not by its file name:
 * `packages-alepha-api-keys` is `api/keys`.
 */
const packageName = (slug: string) =>
  slug
    .replace("packages-alepha-", "")
    .replaceAll("-", "/")
    .replace("/core", "");

/**
 * The page's own half of `<title>`, before the site's ` | Alepha`.
 *
 * Three doc sets share one site, and a guide is often named like a reference
 * page: "Introduction", "Installation" and "Conventions" each titled several
 * pages. The shelf goes after the name, so no two pages share a title and a
 * result says which product it documents.
 */
export const docTitle = (doc: SeoDoc): string => {
  switch (shelfOf(doc)) {
    case "lore":
      return `${doc.name} · Lore`;
    case "bay":
      return `${doc.name} · Bay`;
    case "package":
      return packageName(doc.slug);
    case "cli":
      return `${doc.name} · CLI`;
    case "primitive":
    case "provider":
    case "reference":
      return `${doc.name} · Reference`;
    default:
      return doc.name;
  }
};

/**
 * Where the page comes from, as one sentence a short description is
 * completed with. It carries what the page's own first sentence often leaves
 * out: the product's name and what the product is.
 */
const contextOf = (doc: SeoDoc): string => {
  switch (shelfOf(doc)) {
    case "lore":
      return "From the documentation of Lore, the open-source project management app for teams and their AI agents.";
    case "bay":
      return "From the documentation of Bay, the self-hosted application server of the Alepha suite.";
    case "primitive":
      return `Reference of the ${doc.name} primitive of Alepha, the full-stack TypeScript framework: options, examples and types.`;
    case "provider":
      return `API reference of ${doc.name}, a provider of Alepha, the full-stack TypeScript framework.`;
    case "reference":
      return "From the API reference of Alepha, the full-stack TypeScript framework.";
    case "package":
      return `Documentation of ${packageName(doc.slug)} in Alepha, the full-stack TypeScript framework.`;
    case "cli":
      return "A page of the alepha CLI documentation, the command line of the full-stack TypeScript framework.";
    default:
      return "A guide of Alepha, the full-stack TypeScript framework.";
  }
};

/**
 * Cut a description to what a result shows: at the end of a sentence when
 * one falls late enough, else at a word, with an ellipsis.
 */
export const clipDescription = (
  text: string,
  max = DESCRIPTION_MAX,
): string => {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= max) {
    return clean;
  }
  const head = clean.slice(0, max);
  const sentence = Math.max(head.lastIndexOf(". "), head.lastIndexOf(": "));
  if (sentence >= DESCRIPTION_ENOUGH - 1) {
    return head.slice(0, sentence + 1).replace(/:$/, ".");
  }
  return `${head.slice(0, head.lastIndexOf(" ", max - 2)).replace(/[,;:.]$/, "")}…`;
};

/**
 * A doc page's `<meta name="description">`.
 *
 * The generator takes it from the page's first paragraph, which on a
 * reference page is a single short sentence ("Data tables.") and on a guide
 * can run to 200 characters. A short one is completed with where the page
 * comes from; a long one is cut where a result would cut it anyway.
 */
export const docDescription = (doc: SeoDoc): string => {
  const own = (doc.description ?? "").replace(/\s+/g, " ").trim();
  if (own.length >= DESCRIPTION_ENOUGH) {
    return clipDescription(own);
  }
  // A first sentence that already says what the product is needs no second
  // one saying it again.
  const context = /TypeScript (framework|application)/i.test(own)
    ? "From the documentation of Alepha."
    : contextOf(doc);
  if (!own) {
    return clipDescription(`${doc.name}. ${context}`);
  }
  const sentence = /[.!?]$/.test(own) ? own : `${own}.`;
  return clipDescription(`${sentence} ${context}`);
};

// ─── structured data ──────────────────────────────────────────────────────

type JsonLd = Record<string, unknown>;

/** One JSON-LD block, as a `script` entry of a page's head. */
export const jsonLd = (data: JsonLd): NonNullable<Head["script"]>[number] => ({
  type: "application/ld+json",
  content: JSON.stringify({ "@context": "https://schema.org", ...data }),
});

const organization = (site: string): JsonLd => ({
  "@type": "Organization",
  "@id": `${site}/#organization`,
  name: "Alepha",
  url: `${site}/`,
  logo: `${site}/icon-512.png`,
  sameAs: [REPOSITORY, "https://www.npmjs.com/package/alepha"],
});

const website = (site: string): JsonLd => ({
  "@type": "WebSite",
  "@id": `${site}/#website`,
  name: "Alepha",
  url: `${site}/`,
  inLanguage: "en",
  publisher: { "@id": `${site}/#organization` },
});

const breadcrumbs = (
  site: string,
  trail: Array<{ name: string; path: string }>,
): JsonLd => ({
  "@type": "BreadcrumbList",
  itemListElement: trail.map((item, index) => ({
    "@type": "ListItem",
    position: index + 1,
    name: item.name,
    item: `${site}${item.path}`,
  })),
});

/** The home page: who publishes the site, and the site itself. */
export const siteStructuredData = (site: string) =>
  jsonLd({ "@graph": [organization(site), website(site)] });

/** The framework's page: the source code it presents. */
export const frameworkStructuredData = (site: string, description: string) =>
  jsonLd({
    "@type": "SoftwareSourceCode",
    name: "Alepha",
    description,
    url: `${site}/framework`,
    codeRepository: REPOSITORY,
    programmingLanguage: "TypeScript",
    runtimePlatform: ["Node.js", "Bun", "Cloudflare Workers"],
    license: "https://opensource.org/licenses/MIT",
    author: { "@id": `${site}/#organization` },
  });

/**
 * A doc page: a technical article of its product, and where it sits.
 * `path` is the page's own, as its canonical writes it.
 */
export const docStructuredData = (site: string, doc: SeoDoc, path: string) =>
  jsonLd({
    "@graph": [
      {
        "@type": "TechArticle",
        headline: docTitle(doc),
        description: docDescription(doc),
        url: `${site}${path}`,
        mainEntityOfPage: `${site}${path}`,
        inLanguage: "en",
        ...(doc.lastModified ? { dateModified: doc.lastModified } : {}),
        isPartOf: { "@id": `${site}/#website` },
        author: organization(site),
        publisher: organization(site),
      },
      breadcrumbs(site, [
        { name: "Alepha", path: "/" },
        PRODUCT[doc.product],
        { name: doc.name, path },
      ]),
    ],
  });

/** A blog post: a posting with its date and its author, under the blog. */
export const articleStructuredData = (site: string, article: BlogArticle) =>
  jsonLd({
    "@graph": [
      {
        "@type": "BlogPosting",
        headline: article.seoTitle ?? article.title,
        description: article.excerpt,
        url: `${site}/blog/${article.slug}`,
        mainEntityOfPage: `${site}/blog/${article.slug}`,
        inLanguage: "en",
        datePublished: article.date,
        dateModified: article.date,
        image: `${site}${article.social?.src ?? "/og-image.png"}`,
        articleSection: article.tag,
        author: { "@type": "Person", name: article.author.name },
        publisher: organization(site),
        isPartOf: { "@id": `${site}/#website` },
      },
      breadcrumbs(site, [
        { name: "Alepha", path: "/" },
        { name: "Blog", path: "/blog" },
        { name: article.title, path: `/blog/${article.slug}` },
      ]),
    ],
  });
