import { Alepha } from "alepha";
import { describe, it } from "vitest";

import { ReplyMarkdownHtml } from "../src/api/notifications/ReplyMarkdownHtml.ts";

/**
 * An ordered list keeps the number it was written with (#Q4911): a reply
 * quoting "3." is sent as 3., not 1.
 */
describe("ReplyMarkdownHtml - ordered lists", () => {
  const render = (markdown: string) =>
    Alepha.create().inject(ReplyMarkdownHtml).render(markdown);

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
