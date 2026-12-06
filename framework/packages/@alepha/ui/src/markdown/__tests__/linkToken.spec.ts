import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/**
 * The link colour is CSS only, and jsdom applies no stylesheet, so the
 * `--link` token is pinned by reading the kit's stylesheet: declared in light
 * and in dark, exposed to Tailwind as `text-link`, and holding WCAG AA
 * (4.5:1) against the default page of its mode.
 */
describe("--link in styles.css", () => {
  const css = readFileSync(
    join(fileURLToPath(new URL(".", import.meta.url)), "../../styles.css"),
    "utf8",
  );

  /** The value of `--link` in the first block opened by `selector`. */
  const linkIn = (selector: string): string => {
    const start = css.indexOf(`\n${selector} {`);
    expect(start, `${selector} block`).toBeGreaterThan(-1);
    const match = /\n {2}--link:\s*(#[0-9a-f]{6});/.exec(css.slice(start));
    expect(match, `--link in ${selector}`).not.toBeNull();
    return match![1]!;
  };

  const luminance = (hex: string): number => {
    const [r, g, b] = [1, 3, 5].map((i) => {
      const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const contrast = (a: string, b: string): number => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi! + 0.05) / (lo! + 0.05);
  };

  it("is a Tailwind colour, so `text-link` exists", () => {
    expect(css).toContain("--color-link: var(--link);");
  });

  it("holds AA on white in light", () => {
    expect(contrast(linkIn(":root"), "#ffffff")).toBeGreaterThanOrEqual(4.5);
  });

  it("holds AA on the near-black page in dark", () => {
    // `--background` in `.dark` is oklch(0.145 0 0), about #0a0a0a; a card
    // (oklch(0.205 0 0), about #171717) is the lightest surface prose sits on.
    const dark = linkIn(".dark");
    expect(contrast(dark, "#0a0a0a")).toBeGreaterThanOrEqual(4.5);
    expect(contrast(dark, "#171717")).toBeGreaterThanOrEqual(4.5);
  });
});
