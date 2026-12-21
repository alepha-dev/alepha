import { $env, z } from "alepha";
import { $head, type Head, type HeadLink } from "alepha/react/head";
import { $page, NotFound, Redirection } from "alepha/react/router";
import { $sitemap } from "alepha/react/sitemap";
import { isHttpError, NotFoundError } from "alepha/server";

import {
  BLOG_SLUGS,
  getBlogArticle,
  getBlogArticles,
} from "./components/blog/blogData.ts";
import BlogIndex from "./components/blog/BlogIndex.tsx";
import BlogPost from "./components/blog/BlogPost.tsx";
import Changelog from "./components/Changelog.tsx";
import Docs from "./components/Docs.tsx";
import EcosystemHome from "./components/ecosystem/EcosystemHome.tsx";
import Home from "./components/Home.tsx";
import { DOCS_THEME_BOOT_SCRIPT } from "./components/layout/docsTheme.ts";
import Layout from "./components/layout/Layout.tsx";
import { DOCS_SIDEBAR_BOOT_SCRIPT } from "./components/layout/sidebarWidth.ts";
import BayHome from "./components/product/BayHome.tsx";
import LoreHome from "./components/product/LoreHome.tsx";
import type { DocProduct } from "./config/docs.ts";
import { changelog, docs, docsHref, docsOf } from "./config/docs.ts";
import {
  articleStructuredData,
  docDescription,
  docStructuredData,
  docTitle,
  frameworkStructuredData,
  isIndexable,
  type SeoDoc,
  siteStructuredData,
} from "./helpers/seo.ts";
import { siteCopy } from "./i18n/siteCopy.ts";

/** The blog's feed, written by `gen:llms` beside the other generated files. */
const FEED: HeadLink = {
  rel: "alternate",
  type: "application/rss+xml",
  href: "/blog/rss.xml",
};

const FRAMEWORK_DESCRIPTION =
  "Alepha Framework is a full-stack TypeScript framework: server, ORM, auth, queues, and React SSR for Node, Bun, and Edge. One schema, everywhere.";

/**
 * When each page's content last changed, by the path its `<loc>` carries: a
 * doc page from the last commit on its file, a post from its date, the blog
 * from its newest post. A page with no date of its own (the home page, a
 * product page) is listed with none: a date that moved with every build
 * taught search engines to ignore all of them.
 */
const LAST_MODIFIED = new Map<string, string>([
  ...docs.map((doc): [string, string] => [
    docsHref(doc),
    doc.lastModified ?? "",
  ]),
  ...getBlogArticles().map((article): [string, string] => [
    `/blog/${article.slug}`,
    article.date,
  ]),
  ["/blog", getBlogArticles()[0]?.date ?? ""],
]);

/** The pages marked `noindex`, by path: they are not listed either. */
const UNLISTED = new Set(
  docs.filter((doc) => !isIndexable(doc)).map((doc) => docsHref(doc)),
);

/**
 * `<link rel="alternate">` to a doc set's `llms.txt`, the index an agent
 * should read instead of the HTML around it.
 */
const llmsLink = (product: DocProduct): HeadLink => ({
  rel: "alternate",
  type: "text/plain",
  href: product ? `/${product}/llms.txt` : "/llms.txt",
});

/** The blog's list and its posts, told apart for the transition between them. */
const isBlogList = (state?: { url: URL }) => state?.url.pathname === "/blog";
const isBlogPost = (state?: { url: URL }) =>
  state?.url.pathname.startsWith("/blog/") === true;

declare module "alepha/react/router" {
  interface PagePrimitiveOptions {
    sidebar?: boolean;
  }
}

export class AppRouter {
  env = $env(
    z.object({
      PUBLIC_URL: z.text({ secret: false }).default("https://alepha.dev"),
    }),
  );

  sitemap = $sitemap({
    hostname: this.env.PUBLIC_URL,
    urls: ["/llms.txt", "/bay/llms.txt", "/lore/llms.txt"],
    lastmod: (path) => LAST_MODIFIED.get(path) || undefined,
    exclude: (path) => UNLISTED.has(path),
  });

  head = $head(() => {
    const ogTitle = siteCopy.meta.ecosystemTitle;
    const head: Head = {
      htmlAttributes: { lang: "en" },
      title: "Alepha",
      titleSeparator: " | ",
      description: siteCopy.meta.ecosystemDescription,
      image: `${this.env.PUBLIC_URL}/og-image.png`,
      siteName: "Alepha",
      locale: "en_US",
      type: "website",
      imageWidth: 1200,
      imageHeight: 630,
      imageAlt: ogTitle,
      og: {
        title: ogTitle,
      },
      twitter: {
        card: "summary_large_image",
        title: ogTitle,
      },
      script: [DOCS_THEME_BOOT_SCRIPT, DOCS_SIDEBAR_BOOT_SCRIPT],
      link: [
        {
          rel: "manifest",
          href: "/manifest.json",
        },
        {
          rel: "apple-touch-icon",
          href: "/apple-touch-icon.png",
        },
        llmsLink(""),
      ],
      meta: [
        {
          name: "theme-color",
          content: "#ffffff",
          media: "(prefers-color-scheme: light)",
        },
        {
          name: "theme-color",
          content: "#010409",
          media: "(prefers-color-scheme: dark)",
        },
      ],
    };

    return head;
  });

  layout = $page({
    component: Layout,
    children: () => [
      this.home,
      this.framework,
      this.lore,
      this.bay,
      this.blog,
      this.blogPost,
      this.changelog,
      this.m,
      this.bayDocs,
      this.loreDocs,
      this.github404,
      this.notFound,
    ],
  });

  home = $page({
    path: "/",
    component: EcosystemHome,
    label: "Home",
    static: true,
    head: () => ({
      title: "Write, manage, and host your apps.",
      description: siteCopy.meta.ecosystemDescription,
      script: [siteStructuredData(this.env.PUBLIC_URL)],
    }),
  });

  framework = $page({
    path: "/framework",
    component: Home,
    label: "Framework",
    static: true,
    head: () => ({
      // Under 60 characters before the site's name: a longer one is cut
      // in a result, and this sentence is what people search the framework by.
      title: "A full-stack TypeScript framework. One schema, everywhere.",
      description: FRAMEWORK_DESCRIPTION,
      link: [llmsLink("")],
      script: [
        frameworkStructuredData(this.env.PUBLIC_URL, FRAMEWORK_DESCRIPTION),
      ],
    }),
  });

  lore = $page({
    path: "/lore",
    component: LoreHome,
    label: "Lore",
    static: true,
    head: () => ({
      title: "Lore. Project management, for agents too.",
      description:
        "An open-source lifecycle app for teams and their AI agents. Quests, folios, rooms, and app telemetry, readable and writable over MCP.",
      link: [llmsLink("lore")],
    }),
  });

  bay = $page({
    path: "/bay",
    component: BayHome,
    label: "Bay",
    static: true,
    head: () => ({
      title: "Bay. Your own VPS, without the yak shaving.",
      description:
        "A self-hosted Go application server for apps and sandboxed AI jobs, with TLS, rollback, and verified backups handled for you.",
      link: [llmsLink("bay")],
    }),
  });

  blog = $page({
    path: "/blog",
    component: BlogIndex,
    label: "Blog",
    static: true,
    // Only between the list and a post: the list steps back as a post opens,
    // and comes forward again when the reader returns from one.
    viewTransition: (to, { from }) => {
      if (isBlogPost(to)) return { exit: "blog-list" };
      if (isBlogPost(from)) return { enter: "blog-list" };
    },
    head: () => ({
      title: siteCopy.meta.blogTitle,
      description: siteCopy.meta.blogDescription,
      link: [FEED],
    }),
  });

  blogPost = $page({
    path: "/blog/:slug",
    component: BlogPost,
    schema: { params: z.object({ slug: z.text() }) },
    // From the list, back to it, and from one post to the next.
    viewTransition: (to, { from }) => {
      if (isBlogList(to)) return { exit: "blog-post" };
      if (isBlogPost(to) && isBlogPost(from)) return "blog-post";
      if (isBlogList(from)) return { enter: "blog-post" };
    },
    static: {
      entries: BLOG_SLUGS.map((slug) => ({
        params: { slug },
        label: slug,
      })),
    },
    loader: async ({ params }) => {
      const article = getBlogArticle(params.slug);
      if (!article) throw new NotFoundError("Article not found");
      return { slug: article.slug };
    },
    head: ({ slug }) => {
      const article = getBlogArticle(slug);
      if (!article) {
        return { title: siteCopy.meta.blogTitle };
      }
      const social = article.social;
      return {
        title: article.seoTitle ?? article.title,
        description: article.excerpt,
        type: "article",
        // The post's own picture, with its own size: the site's size beside
        // another picture would have a card crop it wrong.
        ...(social
          ? {
              image: `${this.env.PUBLIC_URL}${social.src}`,
              imageWidth: social.width,
              imageHeight: social.height,
              imageAlt: social.alt,
            }
          : {}),
        link: [FEED],
        meta: [
          { property: "article:published_time", content: article.date },
          { property: "article:modified_time", content: article.date },
          { property: "article:author", content: article.author.name },
          { property: "article:section", content: article.tag },
        ],
        script: [articleStructuredData(this.env.PUBLIC_URL, article)],
      };
    },
  });

  changelog = $page({
    path: "/changelog",
    component: () => <Changelog entries={changelog} />,
    label: "Changelog",
    static: true,
    head: () => ({
      title: "Changelog",
      description: "All notable changes across the Alepha suite.",
    }),
  });

  /**
   * Canonical framework documentation at `/docs/:slug`, preserving all existing
   * external links and search rankings.
   */
  m = $page({
    sidebar: true,
    path: "/docs/:slug",
    component: Docs,
    schema: {
      params: z.object({
        slug: z.text(),
      }),
    },
    static: {
      entries: docsOf("").map((it) => ({
        params: { slug: it.slug },
        label: it.name,
      })),
    },
    loader: async ({ params }) => {
      for (const product of ["bay", "lore"] as const) {
        if (params.slug.startsWith(`${product}-`)) {
          throw new Redirection({
            redirect: docsHref({
              product,
              slug: params.slug.slice(product.length + 1),
            }),
          });
        }
      }
      return this.loadDoc("", params.slug);
    },
    head: (args) => this.docHead(args),
    errorHandler: (error) => {
      if (isHttpError(error, 404)) {
        return <NotFound />;
      }
    },
  });

  bayDocs = $page({
    sidebar: true,
    path: "/bay/docs/:slug",
    component: Docs,
    schema: { params: z.object({ slug: z.text() }) },
    static: {
      entries: docsOf("bay").map((it) => ({
        params: { slug: it.slug },
        label: it.name,
      })),
    },
    loader: async ({ params }) => this.loadDoc("bay", params.slug),
    head: (args) => this.docHead(args),
    errorHandler: (error) => {
      if (isHttpError(error, 404)) {
        return <NotFound />;
      }
    },
  });

  loreDocs = $page({
    sidebar: true,
    path: "/lore/docs/:slug",
    component: Docs,
    schema: { params: z.object({ slug: z.text() }) },
    static: {
      entries: docsOf("lore").map((it) => ({
        params: { slug: it.slug },
        label: it.name,
      })),
    },
    loader: async ({ params }) => this.loadDoc("lore", params.slug),
    head: (args) => this.docHead(args),
    errorHandler: (error) => {
      if (isHttpError(error, 404)) {
        return <NotFound />;
      }
    },
  });

  protected async loadDoc(product: DocProduct, slug: string) {
    for (const doc of docs) {
      if (doc.product === product && doc.slug === slug) {
        return { ...doc, content: await doc.content() };
      }
    }
    throw new NotFoundError("Document not found");
  }

  protected docHead(args: SeoDoc & { keywords?: string[] }): Head {
    const keywords = args.keywords ? args.keywords.join(",") : undefined;

    const link: HeadLink[] = [
      { rel: "alternate", type: "text/markdown", href: `${docsHref(args)}.md` },
    ];
    if (args.product) {
      link.push(llmsLink(args.product));
    }

    return {
      title: docTitle(args),
      description: docDescription(args),
      link,
      script: [docStructuredData(this.env.PUBLIC_URL, args, docsHref(args))],
      meta: [
        ...(keywords ? [{ name: "keywords", content: keywords }] : []),
        // `follow`: the page is not for a result, but its links still lead
        // a crawler to the pages that are.
        ...(isIndexable(args)
          ? []
          : [{ name: "robots", content: "noindex, follow" }]),
      ],
    };
  }

  github404 = $page({
    path: "/404",
    static: true,
    component: () => <NotFound />,
  });

  notFound = $page({
    path: "/*",
    component: () => <NotFound />,
  });
}
