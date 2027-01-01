import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { buttonVariants } from "@alepha/ui";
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

  // A missing picture is a 404 nobody sees: the corner is simply empty.
  it("has the file of every corner picture, light and dark", () => {
    const corners = [
      ...css.matchAll(/--lore-corner:\s*url\("(\/images\/theme\/[^"]+)"\)/g),
    ].map((it) => it[1]!);

    const dark = corners.filter((it) => it.endsWith("-dark.webp"));
    expect(dark.length).toBeGreaterThan(0);
    expect(corners.length).toBe(dark.length * 2);
    for (const path of dark) {
      expect(corners).toContain(path.replace("-dark.", "-light."));
    }
    expect(
      corners.filter(
        (it) => !existsSync(join(import.meta.dirname, "../public", it)),
      ),
    ).toEqual([]);
  });

  // It names classes of the kit's Button: a rename there would leave it
  // matching nothing, and the sheen on, with no error anywhere.
  it("takes the sheen off by classes every solid button has", () => {
    const sheen = rules.filter((rule) =>
      rule.selectors.some((it) => it.startsWith('[data-theme-sheen="off"]')),
    );
    expect(sheen).toHaveLength(1);
    expect(sheen[0]!.body).toContain("background-image: none");
    expect(sheen[0]!.body).toContain("--tw-shadow:");

    const named = [
      ...sheen[0]!.selectors[0]!.matchAll(/\[class~="([^"]+)"\]/g),
    ].map((it) => it[1]!);
    expect(named).toEqual(["group/button", "bg-linear-to-b"]);
    for (const intent of ["primary", "danger", "none"] as const) {
      const classes = buttonVariants({ variant: "solid", intent }).split(/\s+/);
      expect(classes).toEqual(expect.arrayContaining(named));
    }
  });
});
