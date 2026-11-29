import { $env, z } from "alepha";
import { $head, type Head, type HeadLink } from "alepha/react/head";
import { $page, NotFound, Redirection } from "alepha/react/router";
import { $sitemap } from "alepha/react/sitemap";
import { isHttpError, NotFoundError } from "alepha/server";

import { BLOG_SLUGS, getBlogArticle } from "./components/blog/blogData.ts";
import BlogIndex from "./components/blog/BlogIndex.tsx";
import BlogPost from "./components/blog/BlogPost.tsx";
import Changelog from "./components/Changelog.tsx";
import Docs from "./components/Docs.tsx";
import EcosystemHome from "./components/ecosystem/EcosystemHome.tsx";
import Home from "./components/Home.tsx";
import { DOCS_THEME_BOOT_SCRIPT } from "./components/layout/docsTheme.ts";
import Layout from "./components/layout/Layout.tsx";
import BayHome from "./components/product/BayHome.tsx";
import LoreHome from "./components/product/LoreHome.tsx";
import type { DocProduct } from "./config/docs.ts";
import { changelog, docs, docsHref, docsOf } from "./config/docs.ts";
import { siteCopy } from "./i18n/siteCopy.ts";

/**
 * `<link rel="alternate">` to a doc set's `llms.txt`, the index an agent
 * should read instead of the HTML around it.
 */
const llmsLink = (product: DocProduct): HeadLink => ({
  rel: "alternate",
  type: "text/plain",
  href: product ? `/${product}/llms.txt` : "/llms.txt",
});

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
      script: [DOCS_THEME_BOOT_SCRIPT],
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
      this.docsRoot,
      this.frameworkDocsRoot,
      this.m,
      this.frameworkDocs,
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
    }),
  });

  framework = $page({
    path: "/framework",
    component: Home,
    label: "Framework",
    static: true,
    head: () => ({
      title:
        "Framework | A full-stack TypeScript framework. One schema, everywhere.",
      description:
        "Alepha Framework is a full-stack TypeScript framework: server, ORM, auth, queues, and React SSR for Node, Bun, and Edge. One schema, everywhere.",
      link: [llmsLink("")],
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
    head: () => ({
      title: siteCopy.meta.blogTitle,
      description: siteCopy.meta.blogDescription,
    }),
  });

  blogPost = $page({
    path: "/blog/:slug",
    component: BlogPost,
    schema: { params: z.object({ slug: z.text() }) },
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
      return {
        title: article?.title ?? siteCopy.meta.blogTitle,
        description: article?.excerpt ?? siteCopy.meta.blogDescription,
        type: "article",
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

  docsRoot = $page({
    path: "/docs",
    component: () => null,
    loader: async (): Promise<Record<string, unknown>> => {
      throw new Redirection({ redirect: "/docs/guides-introduction" });
    },
  });

  frameworkDocsRoot = $page({
    path: "/framework/docs",
    component: () => null,
    loader: async (): Promise<Record<string, unknown>> => {
      throw new Redirection({ redirect: "/docs/guides-introduction" });
    },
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

  /**
   * `/framework/docs/:slug` alias of `/docs/:slug`, pointing its canonical tag
   * at `/docs/:slug` so existing rankings stay consolidated on `/docs/:slug`.
   */
  frameworkDocs = $page({
    sidebar: true,
    path: "/framework/docs/:slug",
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
    loader: async ({ params }) => this.loadDoc("", params.slug),
    head: (args) => ({
      ...this.docHead(args),
      canonical: `${this.env.PUBLIC_URL}/docs/${args.slug}`,
    }),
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

  protected docHead(args: {
    product: DocProduct;
    slug: string;
    name: string;
    description?: string;
    keywords?: string[];
  }): Head {
    const title = args.slug.startsWith("packages")
      ? args.slug
          .replace("packages-alepha-", "")
          .replaceAll("-", "/")
          .replace("/core", "")
      : args.name;

    const keywords = args.keywords ? args.keywords.join(",") : undefined;

    const link: HeadLink[] = [
      { rel: "alternate", type: "text/markdown", href: `${docsHref(args)}.md` },
    ];
    if (args.product) {
      link.push(llmsLink(args.product));
    }

    return {
      title,
      description: args.description || undefined,
      link,
      meta: keywords
        ? [
            {
              name: "keywords",
              content: keywords,
            },
          ]
        : undefined,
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
