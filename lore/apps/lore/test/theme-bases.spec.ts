import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

import {
  type ThemeBase,
  ThemeBases,
  type ThemeColors,
  ThemeFonts,
  type ThemeMode,
} from "@lore/core/schemas";
import { ThemesProvider } from "@lore/core/web";
import { Alepha } from "alepha";
import type { UiTheme } from "alepha/react/ui";
import { describe, expect, it } from "vitest";

/**
 * A custom theme starts from a built-in one, whose values the dialog shows in
 * its fields (`ThemeBases`). The stylesheets are their source, so this reads
 * them again: a theme retinted in `main.css` and not there would open the
 * dialog on colours the page does not have, and save them as a change.
 */
describe("theme bases", () => {
  const read = (path: string) =>
    readFileSync(join(import.meta.dirname, "..", path), "utf8").replace(
      /\/\*[\s\S]*?\*\//g,
      "",
    );
  const lore = read("src/main.css");
  const ui = read("../../../framework/packages/@alepha/ui/src/theme.css");

  type Tokens = Record<string, string>;

  /**
   * What every rule of exactly this selector declares, the last one wins.
   */
  const declared = (css: string, selector: string): Tokens =>
    Object.fromEntries(
      [...css.matchAll(/(?:^|\n)([^\n{}][^{}]*)\{([^{}]*)\}/g)]
        .filter((it) => it[1]!.trim().replace(/\s+/g, " ") === selector)
        .flatMap((it) => [...it[2]!.matchAll(/(--[\w-]+):\s*([^;]+);/g)])
        .map((it) => [it[1]!, it[2]!.trim().replace(/\s+/g, " ")]),
    );

  /**
   * The tokens of `<html>` under a built-in theme, in the cascade's order.
   */
  const tokensOf = (id: string, mode: ThemeMode): Tokens => ({
    ...declared(ui, ":root"),
    ...(mode === "dark" && declared(ui, ".dark")),
    ...declared(lore, ":root"),
    ...(mode === "dark" && declared(lore, ".dark")),
    ...declared(lore, `.theme-${id}`),
    ...(mode === "dark" &&
      declared(lore, `.dark.theme-${id}, .theme-${id}.dark`)),
  });

  /**
   * Red, green and blue from 0 to 255, then alpha.
   */
  const channels = (color: string): number[] => {
    const hex = color.match(/^#(..)(..)(..)$/);
    if (hex) return [...hex.slice(1).map((it) => Number.parseInt(it, 16)), 1];
    const rgb = color.match(/^rgb\((\d+) (\d+) (\d+) \/ (\d+)%\)$/);
    if (rgb) {
      return [
        Number(rgb[1]),
        Number(rgb[2]),
        Number(rgb[3]),
        Number(rgb[4]) / 100,
      ];
    }
    const oklch = color.match(
      /^oklch\(([\d.]+) ([\d.]+) ([\d.]+)(?: \/ (\d+)%)?\)$/,
    );
    expect(oklch, `a colour this spec can read: ${color}`).not.toBe(null);
    const [l, c, h] = oklch!.slice(1, 4).map(Number) as [
      number,
      number,
      number,
    ];
    const a = c * Math.cos((h * Math.PI) / 180);
    const b = c * Math.sin((h * Math.PI) / 180);
    const long = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const medium = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const short = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
    return [
      4.0767416621 * long - 3.3077115913 * medium + 0.2309699292 * short,
      -1.2684380046 * long + 2.6097574011 * medium - 0.3413193965 * short,
      -0.0041960863 * long - 0.7034186147 * medium + 1.707614701 * short,
    ]
      .map((it) => Math.min(1, Math.max(0, it)))
      .map((it) =>
        it <= 0.0031308 ? 12.92 * it : 1.055 * it ** (1 / 2.4) - 0.055,
      )
      .map((it) => it * 255)
      .concat(oklch![4] ? Number(oklch![4]) / 100 : 1);
  };

  /**
   * `#rrggbb`, a translucent colour laid over `under`.
   */
  const flat = (color: string, under: string): string => {
    const [r, g, b, alpha] = channels(color) as [
      number,
      number,
      number,
      number,
    ];
    const below = channels(under);
    return `#${[r, g, b]
      .map((it, i) => Math.round(it * alpha + below[i]! * (1 - alpha)))
      .map((it) => it.toString(16).padStart(2, "0"))
      .join("")}`;
  };

  it("keeps Tailwind's shadows, times the custom theme's setting (#Q6645)", () => {
    const shadowsOf = (css: string): Tokens =>
      Object.fromEntries(
        [
          ...css.matchAll(/(--shadow-(?:\dxs|xs|sm|md|lg|xl|\dxl)):([^;]+);/g),
        ].map((it) => [it[1]!, it[2]!.trim().replace(/\s+/g, " ")]),
      );
    const tailwind = readFileSync(
      createRequire(import.meta.url).resolve("tailwindcss/theme.css"),
      "utf8",
    );
    const theirs = shadowsOf(tailwind);
    const ours = shadowsOf(lore);

    expect(Object.keys(theirs)).toHaveLength(7);
    expect(
      Object.fromEntries(
        Object.entries(ours).map(([name, value]) => [
          name,
          value.replace(/calc\(([\d.]+) \* var\(--shadow-scale, 1\)\)/g, "$1"),
        ]),
      ),
    ).toEqual(theirs);
    // Every layer of each follows the setting.
    for (const value of Object.values(ours)) {
      expect(value.match(/rgb\(/g)).toHaveLength(
        value.match(/--shadow-scale/g)?.length ?? 0,
      );
    }
  });

  const TOKEN: Record<keyof ThemeColors, string> = {
    primary: "--primary",
    background: "--background",
    card: "--card",
    sidebar: "--sidebar",
    text: "--foreground",
    mutedText: "--muted-foreground",
    border: "--border",
    danger: "--danger",
  };

  class TestThemesProvider extends ThemesProvider {
    public readonly list: UiTheme[] = this.themes;
  }
  const listed = Alepha.create().inject(TestThemesProvider).list;

  it("holds every built-in theme, in the picker's order", () => {
    expect(ThemeBases.ALL.map((it) => it.id)).toEqual(
      listed.map((it) => it.id),
    );
  });

  describe.each(ThemeBases.ALL.map((it) => [it.id, it] as const))(
    "%s",
    (id: string, base: ThemeBase) => {
      it.each(["light", "dark"] as const)(
        "starts from its %s colours",
        (mode) => {
          const tokens = tokensOf(id, mode);

          expect(base.colors[mode]).toEqual(
            Object.fromEntries(
              Object.entries(TOKEN).map(([name, token]) => [
                name,
                flat(tokens[token]!, tokens["--card"]!),
              ]),
            ),
          );
        },
      );

      it("starts from its shadow, its radius and its headings", () => {
        const light = tokensOf(id, "light");
        const dark = tokensOf(id, "dark");

        expect(base.shadowAlpha).toEqual({
          light: Number(light["--shadow-alpha"]),
          dark: Number(dark["--shadow-alpha"]),
        });
        expect(`${base.radius / 16}rem`).toBe(light["--radius"]);
        expect(base.heading).toEqual({
          weight: light["--heading-weight"] ?? "initial",
          tracking: light["--heading-tracking"] ?? "initial",
        });
        expect(base.uppercaseHeadings).toBe(
          light["--heading-transform"] === "uppercase",
        );
      });

      it("starts from its faces and its effects", () => {
        const tokens = tokensOf(id, "light");
        const theme = listed.find((it) => it.id === id)!;
        const stack = (font: string) => ThemeFonts.get(font)?.stack;

        expect(stack(base.fonts.text)).toBe(tokens["--font-sans"]);
        expect(stack(base.fonts.code)).toBe(tokens["--font-mono"]);
        expect(
          base.fonts.heading === "text"
            ? "var(--font-sans)"
            : stack(base.fonts.heading),
        ).toBe(tokens["--font-heading"]);
        expect(base.fontHref).toBe(theme.fontHref);
        expect(base.texture).toBe(theme.texture !== false);
        expect(base.glow).toBe(theme.glow !== false);
        expect(base.sheen).toBe(theme.sheen !== false);
        expect(base.tabs).toBe(theme.tabs ?? "folder");
      });
    },
  );
});
