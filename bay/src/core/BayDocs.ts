import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";

/** One guide of Bay's, as `bay docs` lists it. */
export interface BayDocsPage {
  /** What `bay docs` takes: the file's name without its number (`lore-connector`). */
  slug: string;
  /** The slug alepha.dev gives it: its section and name (`guides-lore-connector`). */
  siteSlug: string;
  /** `guides` or `tutorials`. */
  section: string;
  /** Its `# ` heading. */
  title: string;
  /** Its path under `docs/`. */
  path: string;
}

/** A heading of a page, with the anchor `page#anchor` names it by. */
export interface BayDocsHeading {
  anchor: string;
  title: string;
  depth: number;
  /** Its line in the page, 0-based. */
  line: number;
}

export interface BayDocsMatch {
  page: BayDocsPage;
  /** The heading the line sits under, if any. */
  heading?: BayDocsHeading;
  /** 1-based. */
  line: number;
  text: string;
}

/**
 * Bay's guides, read from the installed package (#Q5268): `@alepha/bay`
 * ships `docs/**` beside `dist/bay.js`, so the pages are always the
 * installed version's and need no network. What `bay docs` prints, and what
 * every `see: bay docs <page>#<section>` pointer of `bay doctor` and of a
 * job's refusal names.
 */
export class BayDocs {
  /**
   * The guides by their path under `docs/`, when they are inside the program
   * rather than beside it: a compiled binary (`scripts/compile.ts` sets it).
   */
  public static embedded?: Record<string, string>;

  /**
   * Where the pages are: `docs/` beside `dist/` in the package, or beside
   * `src/` in the repository.
   */
  public root: string =
    [
      join(import.meta.dir, "..", "docs"),
      join(import.meta.dir, "..", "..", "docs"),
    ].find((dir) => existsSync(join(dir, "1-guides"))) ??
    join(import.meta.dir, "..", "docs");

  public pages(): BayDocsPage[] {
    const out: BayDocsPage[] = [];
    for (const path of this.paths()) {
      const [folder, file] = path.split("/") as [string, string];
      const section = folder.replace(/^\d+-/, "");
      const slug = basename(file, ".md").replace(/^\d+-/, "");
      const title = /^# (.+)$/m.exec(this.text(path))?.[1]?.trim() ?? slug;
      out.push({ slug, siteSlug: `${section}-${slug}`, section, title, path });
    }
    return out;
  }

  /** `<section folder>/<file>.md` of every page, in the guides' order. */
  protected paths(): string[] {
    const embedded = BayDocs.embedded;
    const folders = new Map<string, string[]>();
    const add = (folder: string, file: string) => {
      if (!/^\d+-/.test(folder) || !file.endsWith(".md")) return;
      folders.set(folder, [...(folders.get(folder) ?? []), file]);
    };
    if (embedded) {
      for (const path of Object.keys(embedded)) {
        const [folder, file, ...deeper] = path.split("/");
        if (folder && file && !deeper.length) add(folder, file);
      }
    } else if (existsSync(this.root)) {
      for (const folder of readdirSync(this.root)) {
        try {
          for (const file of readdirSync(join(this.root, folder)))
            add(folder, file);
        } catch {
          // A file beside the sections.
        }
      }
    }
    return this.sorted([...folders.keys()]).flatMap((folder) =>
      this.sorted(folders.get(folder)!).map((file) => `${folder}/${file}`),
    );
  }

  protected text(path: string): string {
    return (
      BayDocs.embedded?.[path] ?? readFileSync(join(this.root, path), "utf8")
    );
  }

  /** A page by its slug, or by its alepha.dev slug. */
  public page(slug: string): BayDocsPage | undefined {
    const wanted = slug.trim().toLowerCase();
    return this.pages().find(
      (page) => page.slug === wanted || page.siteSlug === wanted,
    );
  }

  public read(page: BayDocsPage): string {
    return this.text(page.path);
  }

  /** The headings of a page under its title, with their anchors. */
  public headings(page: BayDocsPage): BayDocsHeading[] {
    const out: BayDocsHeading[] = [];
    let fenced = false;
    this.read(page)
      .split("\n")
      .forEach((text, line) => {
        if (/^\s*(```|~~~)/.test(text)) fenced = !fenced;
        const match = fenced ? null : /^(#{2,6}) (.+)$/.exec(text);
        if (!match) return;
        const title = match[2]!.trim();
        out.push({
          anchor: BayDocs.anchor(title),
          title,
          depth: match[1]!.length,
          line,
        });
      });
    return out;
  }

  /**
   * A page, or one section of it (`page#anchor`): its heading and what
   * follows, down to the next heading as deep or shallower. Undefined when
   * the page or the section does not exist.
   */
  public resolve(
    ref: string,
  ): { page: BayDocsPage; heading?: BayDocsHeading; text: string } | undefined {
    const [slug, anchor] = ref.split("#");
    const page = this.page(slug ?? "");
    if (!page) return undefined;
    const text = this.read(page);
    if (!anchor) return { page, text };
    const headings = this.headings(page);
    const index = headings.findIndex(
      (it) => it.anchor === anchor.toLowerCase(),
    );
    if (index < 0) return undefined;
    const heading = headings[index]!;
    const next = headings
      .slice(index + 1)
      .find((it) => it.depth <= heading.depth);
    const lines = text.split("\n");
    return {
      page,
      heading,
      text: lines.slice(heading.line, next?.line ?? lines.length).join("\n"),
    };
  }

  /** Every line containing the text, case-insensitively, with its page and heading. */
  public grep(text: string): BayDocsMatch[] {
    const needle = text.trim().toLowerCase();
    if (!needle) return [];
    const out: BayDocsMatch[] = [];
    for (const page of this.pages()) {
      const headings = this.headings(page);
      this.read(page)
        .split("\n")
        .forEach((line, index) => {
          if (!line.toLowerCase().includes(needle)) return;
          const heading = headings.findLast((it) => it.line <= index);
          out.push({
            page,
            ...(heading ? { heading } : {}),
            line: index + 1,
            text: line.trim(),
          });
        });
    }
    return out;
  }

  /** The pages whose slug or title is closest to what was asked, best first. */
  public suggest(query: string, count = 5): BayDocsPage[] {
    const wanted = query.split("#")[0]!.trim().toLowerCase();
    return this.pages()
      .map((page) => ({
        page,
        score: Math.min(
          BayDocs.distance(wanted, page.slug),
          BayDocs.distance(wanted, page.title.toLowerCase()),
          page.slug.includes(wanted) ||
            page.title.toLowerCase().includes(wanted)
            ? 0
            : Number.POSITIVE_INFINITY,
        ),
      }))
      .sort((a, b) => a.score - b.score)
      .slice(0, count)
      .map((it) => it.page);
  }

  /** A heading's anchor, as alepha.dev and GitHub make it. */
  public static anchor(title: string): string {
    return title
      .toLowerCase()
      .replace(/`/g, "")
      .replace(/[^\p{L}\p{N}\s-]/gu, "")
      .trim()
      .replace(/\s/g, "-");
  }

  protected static distance(a: string, b: string): number {
    const row = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      let previous = row[0]!;
      row[0] = i;
      for (let j = 1; j <= b.length; j++) {
        const kept = row[j]!;
        row[j] = Math.min(
          row[j]! + 1,
          row[j - 1]! + 1,
          previous + (a[i - 1] === b[j - 1] ? 0 : 1),
        );
        previous = kept;
      }
    }
    return row[b.length]!;
  }

  protected sorted(names: string[]): string[] {
    return names.toSorted(
      (a, b) =>
        Number.parseInt(a, 10) - Number.parseInt(b, 10) || a.localeCompare(b),
    );
  }

  /** The line a check or a refusal ends with, pointing at the page that explains it. */
  public static seeDocs(ref: string): string {
    return `see: bay docs ${ref}`;
  }
}
