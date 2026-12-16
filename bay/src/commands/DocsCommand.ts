import { $inject, AlephaError, z } from "alepha";
import { $command } from "alepha/command";

import { BayDocs } from "../core/BayDocs.ts";
import { BayOutput } from "../core/BayOutput.ts";

/**
 * `bay docs` (#Q5268): Bay's guides for the installed version, read from the
 * package, offline, word for word. Plain markdown with no colour, whatever the
 * terminal: the reader is usually an agent piping it.
 *
 * ```bash
 * bay docs                         # the index: one line per page
 * bay docs lore-connector          # one page
 * bay docs lore-connector#agents   # one section of it
 * bay docs --grep memoryMax        # every line mentioning it
 * ```
 *
 * The bare command prints the index, never the whole corpus. An unknown page
 * or section prints the closest ones and exits with 1.
 */
export class DocsCommand {
  /** How many `--grep` lines are printed before the rest is counted instead. */
  public static readonly GREP_LIMIT = 200;

  protected readonly docs = $inject(BayDocs);
  protected readonly out = $inject(BayOutput);

  public readonly run = $command({
    name: "docs",
    description:
      "Print Bay's guides for this version, offline: the index, a page, a page#section, or --grep results",
    args: z.text({ title: "page", trim: true }).optional(),
    flags: z.object({
      grep: z
        .text({ trim: true })
        .describe("Print every line of every page containing this text")
        .optional(),
    }),
    handler: ({ args, flags }) => {
      const pages = this.docs.pages();
      if (!pages.length) {
        throw new AlephaError(
          `No guide found under ${this.docs.root}: this Bay was installed without its docs`,
        );
      }
      if (flags.grep) return this.grep(flags.grep);
      if (args) return this.page(args);
      this.index();
    },
  });

  protected index(): void {
    const lines = [
      "# Bay docs",
      "",
      "Bay's guides, for the version installed on this machine.",
      "",
      "- `bay docs <page>` prints one page, `bay docs <page>#<section>` one section of it.",
      "- `bay docs --grep <text>` prints every line containing the text.",
      "- `bay doctor` ends each warning with the section that explains it.",
    ];
    let section = "";
    for (const page of this.docs.pages()) {
      if (page.section !== section) {
        section = page.section;
        lines.push(
          "",
          `## ${section[0]!.toUpperCase()}${section.slice(1)}`,
          "",
        );
      }
      lines.push(`- ${page.slug} (${page.title})`);
    }
    this.out.line(lines.join("\n"));
  }

  protected page(ref: string): void {
    const found = this.docs.resolve(ref);
    if (found) {
      this.out.line(found.text.trimEnd());
      return;
    }
    const [slug, anchor] = ref.split("#");
    const page = this.docs.page(slug ?? "");
    if (page && anchor) {
      this.out.line(
        [
          `${page.slug} has no section "${anchor}". Its sections:`,
          "",
          ...this.docs
            .headings(page)
            .map((it) => `- ${page.slug}#${it.anchor} (${it.title})`),
        ].join("\n"),
      );
      throw new AlephaError(`No section "${anchor}" in ${page.slug}`);
    }
    this.out.line(
      [
        `No page matches "${slug}". Closest:`,
        "",
        ...this.docs.suggest(ref).map((it) => `- ${it.slug} (${it.title})`),
        "",
        "Print one with `bay docs <page>`, or the index with `bay docs`.",
      ].join("\n"),
    );
    throw new AlephaError(`No docs page matches "${slug}"`);
  }

  protected grep(text: string): void {
    const matches = this.docs.grep(text);
    if (!matches.length) {
      this.out.line(`No page contains "${text}".`);
      return;
    }
    const lines = matches
      .slice(0, DocsCommand.GREP_LIMIT)
      .map(
        (match) =>
          `${match.page.slug}${match.heading ? `#${match.heading.anchor}` : ""}:${match.line}: ${match.text}`,
      );
    if (matches.length > DocsCommand.GREP_LIMIT) {
      lines.push(
        "",
        `... ${matches.length - DocsCommand.GREP_LIMIT} more lines. Narrow the search, or print a page with \`bay docs <page>\`.`,
      );
    }
    this.out.line(lines.join("\n"));
  }
}
