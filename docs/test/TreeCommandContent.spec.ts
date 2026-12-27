import { compileFunction } from "node:vm";

import { Alepha } from "alepha";
import { describe, expect, it } from "vitest";

import { TreeCommand } from "../scripts/gen-tree.ts";
import { outlineEntries } from "../src/helpers/outline.ts";

describe("TreeCommand content", () => {
  const render = (markdown: string): Promise<string> =>
    Alepha.create().inject(TreeCommand).renderContent(markdown);

  describe("headings", () => {
    it("should show a component's name instead of making a tag of it", async () => {
      const html = await render("### `<Link>` component\n\nText.\n");

      expect(html).toContain("<code>&lt;Link&gt;</code> component</h3>");
      expect(html).not.toContain("<Link>");
      expect(outlineEntries(html)).toEqual([
        { id: "link-component", label: "<Link> component", level: 2 },
      ]);
    });

    it("should keep quotes and ampersands", async () => {
      const html = await render('## "Sync" & more\n');

      expect(html).toContain("&quot;Sync&quot; &amp; more</h2>");
      expect(outlineEntries(html)[0]?.label).toBe('"Sync" & more');
    });
  });

  describe("copy buttons", () => {
    /**
     * Runs what the page's own button runs, and answers what it copied.
     */
    const copied = (html: string): string => {
      const [button] = html.match(/<button class="code-block-copy"[^>]*>/)!;
      const attribute = (name: string) =>
        button.match(new RegExp(`\\s${name}="([^"]*)"`))![1]!;
      let text = "";
      compileFunction(attribute("onclick"), ["navigator", "setTimeout"]).call(
        { getAttribute: attribute },
        {
          clipboard: {
            writeText: (value: string) => {
              text = value;
            },
          },
        },
        () => {},
      );
      return text;
    };

    it.each([
      ["a plain block", "json", '{ "name": "café → thé" }'],
      ["a block with line numbers", "ts", "const label = 'café → 日本';"],
      ["a package manager block", "bash", "npm install alepha # déjà → fait"],
    ])("should keep non-ASCII characters in %s", async (_, lang, code) => {
      const html = await render(`\`\`\`${lang}\n${code}\n\`\`\`\n`);

      expect(copied(html)).toBe(code);
    });
  });
});
