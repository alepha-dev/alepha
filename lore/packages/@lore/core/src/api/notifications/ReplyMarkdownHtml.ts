import { $inject } from "alepha";

import {
  formatReference,
  parseTypedReference,
  type ReferenceKind,
  type TypedReference,
} from "../../schemas/typedReference.ts";
import { NotificationHtmlEscaper } from "./NotificationHtmlEscaper.ts";

export interface ReplyMarkdownHtmlOptions {
  /**
   * Public origin of the Lore instance (e.g. `https://lore.alepha.app`).
   * Together with `projectSlug`, turns Lore typed references (`[[#E242]]`
   * and bare `#E241`) into clickable links to their Lore pages (#Q5742).
   */
  baseUrl?: string;
  /**
   * Project URL slug (e.g. `alepha`).
   */
  projectSlug?: string;
}

const REFERENCE_PATHS: Record<
  ReferenceKind,
  (slug: string, id: number) => string
> = {
  quest: (slug, id) => `/${slug}/quests/${id}`,
  epic: (slug, id) => `/${slug}/epics/${id}`,
  folio: (slug, id) => `/${slug}/folios/${id}`,
  feedback: (slug, id) => `/${slug}/feedback?feedback=${id}`,
  // Releases route by tag rather than number; fall back to the releases list.
  release: (slug) => `/${slug}/releases`,
  persona: (slug, id) => `/${slug}/requirements/personas/${id}`,
  usecase: (slug, id) => `/${slug}/requirements/use-cases/${id}`,
  requirement: (slug, id) => `/${slug}/requirements?requirement=${id}`,
  pull_request: (slug, id) => `/${slug}/code/pulls/${id}`,
};

/**
 * An agent's reply, Markdown, as an email's HTML (#Q4278). Small on purpose:
 * headings, paragraphs, lists, fenced code, bold, italic, inline code,
 * links and Lore typed references (#Q5742). Every text is escaped first, so
 * nothing the agent wrote reaches the mail as markup of its own; a link
 * keeps only an `http(s)` address.
 */
export class ReplyMarkdownHtml {
  protected readonly escaper = $inject(NotificationHtmlEscaper);

  public render(markdown: string, options?: ReplyMarkdownHtmlOptions): string {
    const refContext = this.resolveRefContext(options);
    const out: string[] = [];
    const lines = markdown.replace(/\r\n/g, "\n").split("\n");
    let paragraph: string[] = [];
    let list: { ordered: boolean; start: number; items: string[] } | undefined;
    let code: string[] | undefined;
    const flushParagraph = () => {
      if (paragraph.length) {
        out.push(
          `<p style="margin: 0 0 12px;">${this.inline(paragraph.join(" "), refContext)}</p>`,
        );
        paragraph = [];
      }
    };
    const flushList = () => {
      if (list) {
        const tag = list.ordered ? "ol" : "ul";
        // An ordered list keeps the number it was written with: "3." is
        // sent as 3., not 1.
        const start =
          list.ordered && list.start !== 1 ? ` start="${list.start}"` : "";
        out.push(
          `<${tag}${start} style="margin: 0 0 12px; padding-left: 20px;">${list.items
            .map((item) => `<li>${this.inline(item, refContext)}</li>`)
            .join("")}</${tag}>`,
        );
        list = undefined;
      }
    };
    for (const line of lines) {
      if (code) {
        if (line.trim().startsWith("```")) {
          out.push(
            `<pre class="lore-md-pre" style="margin: 0 0 12px; padding: 10px 12px; background: #f4f4f5; border: 1px solid #e4e4e7; border-radius: 6px; color: #18181b; font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 13px; line-height: 20px; white-space: pre-wrap;">${this.escaper.escape(code.join("\n"))}</pre>`,
          );
          code = undefined;
        } else {
          code.push(line);
        }
        continue;
      }
      if (line.trim().startsWith("```")) {
        flushParagraph();
        flushList();
        code = [];
        continue;
      }
      const heading = /^(#{1,6})\s+(.*)$/.exec(line);
      if (heading) {
        flushParagraph();
        flushList();
        const level = Math.min(heading[1]!.length + 1, 6);
        out.push(
          `<h${level} style="margin: 16px 0 8px;">${this.inline(heading[2]!, refContext)}</h${level}>`,
        );
        continue;
      }
      const bullet = /^\s*[-*]\s+(.*)$/.exec(line);
      const numbered = /^\s*(\d+)[.)]\s+(.*)$/.exec(line);
      if (bullet || numbered) {
        flushParagraph();
        const ordered = !bullet;
        if (list && list.ordered !== ordered) flushList();
        list ??= {
          ordered,
          start: numbered ? Number(numbered[1]) : 1,
          items: [],
        };
        list.items.push(bullet ? bullet[1]! : numbered![2]!);
        continue;
      }
      if (!line.trim()) {
        flushParagraph();
        flushList();
        continue;
      }
      flushList();
      paragraph.push(line.trim());
    }
    if (code) {
      out.push(
        `<pre class="lore-md-pre" style="margin: 0 0 12px; padding: 10px 12px; background: #f4f4f5; border: 1px solid #e4e4e7; border-radius: 6px; color: #18181b; font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 13px; line-height: 20px; white-space: pre-wrap;">${this.escaper.escape(code.join("\n"))}</pre>`,
      );
    }
    flushParagraph();
    flushList();
    return out.join("\n");
  }

  /**
   * One line's inline marks, on escaped text.
   */
  protected inline(
    text: string,
    refContext?: { baseUrl: string; slug: string },
  ): string {
    const codes: string[] = [];
    const links: string[] = [];
    let html = this.escaper
      .escape(text)
      .replace(/`([^`]+)`/g, (_match, inner: string) => {
        codes.push(inner);
        return `\uE000${codes.length - 1}\uE000`;
      })
      .replace(
        /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g,
        (_match, label: string, href: string) => {
          links.push(this.anchor(href, this.emphasis(label)));
          return `\uE001${links.length - 1}\uE001`;
        },
      );
    if (refContext) {
      const pushRef = (ref: TypedReference): string => {
        const href = `${refContext.baseUrl}${REFERENCE_PATHS[ref.kind](refContext.slug, ref.id)}`;
        links.push(this.anchor(href, formatReference(ref.kind, ref.id)));
        return `\uE001${links.length - 1}\uE001`;
      };
      html = html
        .replace(/\[\[([^\]\n]+)\]\]/g, (match, body: string) => {
          const ref = parseTypedReference(body);
          return ref ? pushRef(ref) : match;
        })
        .replace(
          /(^|[^\w#/])#([A-Za-z]+)(\d+)\b/g,
          (match, prefix: string, letters: string, id: string) => {
            const ref = parseTypedReference(`#${letters}${id}`);
            return ref ? `${prefix}${pushRef(ref)}` : match;
          },
        );
    }
    html = this.emphasis(html)
      .replace(
        /\uE001(\d+)\uE001/g,
        (_match, index: string) => links[Number(index)]!,
      )
      .replace(
        /\uE000(\d+)\uE000/g,
        (_match, index: string) =>
          `<code class="lore-md-code" style="background: #f4f4f5; color: #18181b; padding: 1px 5px; border-radius: 4px; font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 13px;">${codes[Number(index)]}</code>`,
      );
    return html;
  }

  protected emphasis(text: string): string {
    return text
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/(^|[^*])\*([^*]+)\*/g, "$1<em>$2</em>");
  }

  protected anchor(href: string, label: string): string {
    return `<a href="${href}" class="lore-md-a" style="color: #18181b; text-decoration: underline;">${label}</a>`;
  }

  protected resolveRefContext(
    options?: ReplyMarkdownHtmlOptions,
  ): { baseUrl: string; slug: string } | undefined {
    const base = options?.baseUrl?.trim().replace(/\/+$/, "") ?? "";
    const slug = options?.projectSlug?.trim() ?? "";
    if (!slug || !/^https?:\/\/\S+$/i.test(base)) return undefined;
    return {
      baseUrl: this.escaper.escape(base),
      slug: encodeURIComponent(slug),
    };
  }
}
