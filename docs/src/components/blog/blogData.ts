/** The picture at the top of an article: the suite stage. */
export type BlogCoverId = "suite";

export type BlogPipelineIcon =
  | "quest"
  | "agent"
  | "pr"
  | "verify"
  | "deploy"
  | "edit"
  | "test"
  | "fix";

export interface BlogBarRow {
  label: string;
  /** Bar length, 0 to 100. */
  value: number;
  display: string;
  accent: boolean;
}

export interface BlogTerminalLine {
  kind: "cmd" | "out" | "ok" | "dim";
  text: string;
}

/**
 * One block of an article body. Text blocks take `code` spans in backticks
 * and `[label](href)` links. A `shot` names a screenshot under `public/`
 * without its `-light.png` or `-dark.png` suffix: both themes exist for every
 * one of them.
 */
export type BlogBlock =
  | { type: "p"; text: string }
  | { type: "h2"; text: string }
  | { type: "h3"; text: string }
  | { type: "list"; items: string[] }
  | { type: "quote"; text: string; by: string }
  | { type: "stats"; items: Array<{ value: string; label: string }> }
  | { type: "code"; file: string; code: string }
  | {
      /** A picture under `public/`, the same in both themes. */
      type: "image";
      src: string;
      alt: string;
      /** A seedling growing out of the picture, where its stem meets the ground (960x600 pixels). */
      sprout?: { x: number; y: number };
    }
  | {
      type: "shot";
      base: string;
      alt: string;
      address: string;
      caption: string;
      width?: number;
      height?: number;
    }
  | {
      type: "terminal";
      title: string;
      lines: BlogTerminalLine[];
      caption: string;
    }
  | {
      type: "line";
      title: string;
      unit: string;
      labels: string[];
      values: number[];
      marker?: { index: number; label: string };
      caption: string;
    }
  | { type: "bars"; title: string; rows: BlogBarRow[]; caption: string }
  | {
      type: "pipeline";
      steps: Array<{ icon: BlogPipelineIcon; label: string; detail: string }>;
      caption: string;
    }
  | { type: "star"; text: string; label: string; href: string };

export type BlogKind = "release" | "article";

export interface BlogAuthor {
  name: string;
  initials: string;
  /** A square picture under `public/`, shown round. */
  avatar?: string;
}

export interface BlogArticle {
  slug: string;
  kind: BlogKind;
  isSample: boolean;
  date: string;
  readTime: string;
  tag: string;
  title: string;
  subtitle: string;
  excerpt: string;
  author: BlogAuthor;
  sampleNotice?: string;
  /**
   * The picture a link to the post unfurls with, under `public/`, with its
   * real size: the site's own when the post names none.
   */
  social?: { src: string; width: number; height: number; alt: string };
  /** The picture at the top, when the post has one. */
  cover?: BlogCoverId;
  coverCaption?: string;
  blocks: BlogBlock[];
}

export const BLOG_SLUGS = ["first"] as const;

export type BlogSlug = (typeof BLOG_SLUGS)[number];

const NICOLAS: BlogAuthor = {
  name: "Nicolas Foures",
  initials: "NF",
  avatar: "/blog/authors/nicolas-foures.jpg",
};

const first: BlogArticle = {
  slug: "first",
  kind: "article",
  isSample: false,
  date: "2026-11-29",
  readTime: "2 min",
  tag: "News",
  title: "First!",
  subtitle: "Alepha has a blog.",
  excerpt:
    "Technical posts about Alepha, and announcements of the next releases and new features.",
  author: NICOLAS,
  social: {
    src: "/blog/first/sunrise.webp",
    width: 960,
    height: 600,
    alt: "The sun rising over misty hills, a seedling growing on the nearest one",
  },
  blocks: [
    {
      type: "image",
      src: "/blog/first/sunrise.webp",
      alt: "The sun rising over misty hills, a seedling growing on the nearest one",
      sprout: { x: 480, y: 507 },
    },
    {
      type: "p",
      text: "Hello everyone! This is the place where you'll find posts on technical topics around Alepha, and announcements of the releases to come or of new features.",
    },
    { type: "h2", text: "A suite of tools" },
    {
      type: "p",
      text: "Alepha is a [TypeScript framework](/framework), a project management app ([Alepha Lore](/lore)) and a multitask HTTP server ([Alepha Bay](/bay)).",
    },
    {
      type: "p",
      text: "It's mainly built by one person, and it's heavily AI-assisted, not to say AI-generated now. There is no commercial goal behind the scenes; it's just a passion project, now used in production on real projects.",
    },
    { type: "h3", text: "A framework" },
    {
      type: "p",
      text: "The framework was born in 2023, before the AI invasion, to solve one problem: strictly standardizing [Node.js](https://nodejs.org) + [React](https://react.dev) + [Vite](https://vite.dev) code. It wasn't planned, but it turned out to be very useful later on: AI agents love uniform code, which slowly turned the framework into a gigantic boilerplate for vibe-coded projects (and I own that).",
    },
    {
      type: "p",
      text: "More about the framework and its features [here](/framework).",
    },
    { type: "h3", text: "Lore" },
    {
      type: "p",
      text: "To manage the framework's tasks, I did what most developers do: I built yet another to-do list app. It was perfect for dogfooding, and it pushed the [Cloudflare](https://www.cloudflare.com) integration a long way, since Alepha had only been used for [Docker](https://www.docker.com)/[k8s](https://kubernetes.io) production before. A year later, the little to-do list app has 626 `$action` and about 112 `$entity`.",
    },
    {
      type: "p",
      text: "Today it has become a massive tool, with full AI integration. It has even become a dev tool for non-coders, and more features are coming.",
    },
    {
      type: "p",
      text: "Lore's full description and screenshots are [here](/lore).",
    },
    { type: "h3", text: "Bay" },
    {
      type: "p",
      text: "The idea was to stop installing [nginx](https://nginx.org), [certbot](https://certbot.eff.org), backups and the rest on every VPS.",
    },
    {
      type: "p",
      text: "I used [Caddy](https://caddyserver.com)'s [CertMagic](https://github.com/caddyserver/certmagic) to build my HTTP server, added a deep integration so Lore can control it over WebSocket, and on top of that a launcher to run apps in the Alepha or [Docker](https://www.docker.com) format. Today it has also become a job launcher, to run prompts on a server.",
    },
    {
      type: "p",
      text: "More about Bay and how it works [here](/bay).",
    },
    { type: "h2", text: "What's next?" },
    {
      type: "p",
      text: "Releasing v1, for sure, which will freeze all of Alepha's APIs. Until then, releases bring framework bug fixes and new Lore features.",
    },
    {
      type: "star",
      text: "If you like the project, a star on GitHub helps a lot.",
      label: "Star on GitHub",
      href: "https://github.com/alepha-dev/alepha",
    },
  ],
};

const ARTICLES: BlogArticle[] = [first];

/** Every post, newest first. */
export const getBlogArticles = (): BlogArticle[] => ARTICLES;

export const getBlogArticle = (slug: string): BlogArticle | undefined =>
  ARTICLES.find((article) => article.slug === slug);

/** An article's date as a reader sees it, the same on the server and in the browser. */
export const formatBlogDate = (date: string): string =>
  new Intl.DateTimeFormat("en-US", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${date}T00:00:00Z`));

/** The anchor of a section heading, from its text. */
export const blogHeadingId = (text: string): string =>
  text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

/** A short title is set as a poster, a long one as a headline. */
export const blogTitleSize = (title: string): "poster" | "headline" =>
  title.length <= 16 ? "poster" : "headline";
