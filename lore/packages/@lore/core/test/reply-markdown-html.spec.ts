import { Alepha } from "alepha";
import { describe, it } from "vitest";

import {
  ReplyMarkdownHtml,
  type ReplyMarkdownHtmlOptions,
} from "../src/api/notifications/ReplyMarkdownHtml.ts";

/**
 * An ordered list keeps the number it was written with (#Q4911): a reply
 * quoting "3." is sent as 3., not 1.
 */
describe("ReplyMarkdownHtml - ordered lists", () => {
  const render = (markdown: string, options?: ReplyMarkdownHtmlOptions) =>
    Alepha.create().inject(ReplyMarkdownHtml).render(markdown, options);

  it("should write start on a list whose first number is not 1", ({
    expect,
  }) => {
    const html = render("3. a\n4. b");

    expect(html).toContain('<ol start="3"');
    expect(html).toContain("<li>a</li><li>b</li>");
  });

  it("should write start for a single item numbered 2", ({ expect }) => {
    expect(render("2. yes")).toContain('<ol start="2"');
  });

  it("should write no start on a list that starts at 1", ({ expect }) => {
    const html = render("1. a\n2. b");

    expect(html).toContain("<ol style=");
    expect(html).not.toContain("start=");
  });

  it("should leave a bullet list without start", ({ expect }) => {
    expect(render("- a\n- b")).not.toContain("start=");
  });

  it("styles code blocks, inline code and links in zinc with dark-mode classes", ({
    expect,
  }) => {
    const html = render(
      "Check [the docs](https://lore.example) and run `yarn test`:\n\n```\nyarn v\n```",
    );

    expect(html).toContain('class="lore-md-a"');
    expect(html).toContain('class="lore-md-code"');
    expect(html).toContain('class="lore-md-pre"');
    expect(html).toContain("#f4f4f5");
    expect(html).toContain("#18181b");
    expect(html).not.toContain("#4f46e5");
    expect(html).not.toContain("#f3f4f6");
  });
});

describe("ReplyMarkdownHtml - typed references (#Q5742)", () => {
  const opts: ReplyMarkdownHtmlOptions = {
    baseUrl: "https://lore.example/",
    projectSlug: "acme",
  };
  const render = (markdown: string, options: ReplyMarkdownHtmlOptions = opts) =>
    Alepha.create().inject(ReplyMarkdownHtml).render(markdown, options);

  it("links bracketed and bare references for every reference kind", ({
    expect,
  }) => {
    const html = render(
      "- [[#E242]] (3 quests: [[#Q5726]], [[#q5727]]): #E241 and [[#F12]], #P120, [[#R3]], #A2, [[#U7]], #S15, [[#PR42]], #PR43",
    );

    expect(html).toContain(
      '<a href="https://lore.example/acme/epics/242" class="lore-md-a"',
    );
    expect(html).toContain(">#E242</a>");
    expect(html).toContain('href="https://lore.example/acme/quests/5726"');
    expect(html).toContain(">#Q5726</a>");
    expect(html).toContain('href="https://lore.example/acme/quests/5727"');
    expect(html).toContain(">#Q5727</a>");
    expect(html).toContain('href="https://lore.example/acme/epics/241"');
    expect(html).toContain('href="https://lore.example/acme/folios/12"');
    expect(html).toContain(
      'href="https://lore.example/acme/feedback?feedback=120"',
    );
    expect(html).toContain('href="https://lore.example/acme/releases"');
    expect(html).toContain(">#R3</a>");
    expect(html).toContain(
      'href="https://lore.example/acme/requirements/personas/2"',
    );
    expect(html).toContain(
      'href="https://lore.example/acme/requirements/use-cases/7"',
    );
    expect(html).toContain(
      'href="https://lore.example/acme/requirements?requirement=15"',
    );
    expect(html).toContain('href="https://lore.example/acme/code/pulls/42"');
    expect(html).toContain(">#PR42</a>");
    expect(html).toContain('href="https://lore.example/acme/code/pulls/43"');
    expect(html).toContain(">#PR43</a>");
    expect(html).not.toContain("[[");
    expect(html).not.toContain("]]");
  });

  it("supports emphasis around references", ({ expect }) => {
    const html = render("**[[#E242]]** and *#Q12*");

    expect(html).toContain(
      '<strong><a href="https://lore.example/acme/epics/242"',
    );
    expect(html).toContain('<em><a href="https://lore.example/acme/quests/12"');
  });

  it("does not rewrite code, existing links, URLs, untyped numbers or unknown letters", ({
    expect,
  }) => {
    const html = render(
      [
        "Keep `[[#E242]]` and `#Q12`, [#E242](https://other.example/x), https://other.example/#Q12, #123, #QA12, #Z99, [[#Z99]].",
        "",
        "```",
        "[[#E242]] #Q12",
        "```",
      ].join("\n"),
    );

    expect(html).toContain(">[[#E242]]</code>");
    expect(html).toContain(">#Q12</code>");
    expect(html).toContain(
      '<a href="https://other.example/x" class="lore-md-a" style="color: #18181b; text-decoration: underline;">#E242</a>',
    );
    expect(html).not.toContain("https://lore.example/acme");
    expect(html).toContain("#123, #QA12, #Z99, [[#Z99]].");
    expect(html).toContain(">[[#E242]] #Q12</pre>");
  });

  it("leaves references as plain text when baseUrl is missing or not http(s)", ({
    expect,
  }) => {
    expect(render("See [[#E242]] and #Q12", {})).not.toContain("<a ");
    expect(
      render("See [[#E242]] and #Q12", {
        baseUrl: "",
        projectSlug: "acme",
      }),
    ).not.toContain("<a ");
    expect(
      render("See [[#E242]] and #Q12", {
        baseUrl: "javascript:alert(1)",
        projectSlug: "acme",
      }),
    ).not.toContain("<a ");
  });
});
