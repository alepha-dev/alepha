import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * A theme can turn off its texture and its glow (`ThemesProvider`), and
 * `main.css` leaves each decoration out by naming its selector. This reads the
 * stylesheet because the failure it guards is silent: a decoration added later
 * and not named there is drawn on a theme that asked for flat surfaces.
 */
describe("theme decorations", () => {
  const css = readFileSync(
    join(import.meta.dirname, "../src/main.css"),
    "utf8",
  ).replace(/\/\*[\s\S]*?\*\//g, "");

  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({
    selectors: match[1]!.split(",").map((it) => it.trim().replace(/\s+/g, " ")),
    body: match[2]!,
  }));

  const offSelectors = new Set(
    rules
      .flatMap((rule) => rule.selectors)
      .filter((it) => /^\[data-theme-(texture|glow)="off"\] /.test(it))
      .map((it) => it.replace(/^\[[^\]]+\] /, "")),
  );

  /** A pattern (an SVG tile, a dot grid) or a soft light: what a rule draws. */
  const draws = (body: string) =>
    /mask-image:\s*url\(/.test(body) ||
    /background(-image)?:\s*radial-gradient\(/.test(body);

  it("leaves out every texture and glow of main.css under its mark", () => {
    const decorations = new Set(
      rules
        .filter((rule) => draws(rule.body))
        .flatMap((rule) => rule.selectors)
        .map((it) => it.replace(/^\.dark /, "")),
    );

    expect(decorations.size).toBeGreaterThan(5);
    expect([...decorations].filter((it) => !offSelectors.has(it))).toEqual([]);
  });
});
