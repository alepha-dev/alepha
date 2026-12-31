import { describe, expect, it } from "vitest";

import { USER_PREFERENCE_MAX_BYTES } from "../api/schemas/userPreferenceSchema.ts";
import { CustomThemes } from "./CustomThemes.ts";
import { type CustomTheme, customThemeSchema } from "./customThemeSchema.ts";
import { HexColors } from "./HexColors.ts";
import { ThemeBases } from "./ThemeBases.ts";
import { ThemeFonts } from "./ThemeFonts.ts";

const COLORS = {
  primary: "#123456",
  background: "#123457",
  card: "#123458",
  sidebar: "#123459",
  text: "#fffff0",
  mutedText: "#fffff1",
  border: "#12345a",
  danger: "#ff4455",
};

/**
 * Every setting away from Mona's.
 */
const FULL = {
  colors: { light: COLORS, dark: COLORS },
  fonts: { text: "ibm-plex-sans", heading: "cinzel", code: "ibm-plex-mono" },
  radius: 16,
  shadow: 150,
  texture: false,
  glow: false,
  sheen: false,
  uppercaseHeadings: true,
} satisfies Partial<CustomTheme>;

describe("customThemeSchema", () => {
  const minimal = { id: "custom-1", name: "Copper", base: "mona" };
  const mona = ThemeBases.get("mona").colors.light;
  const accepts = (change: object) =>
    customThemeSchema.safeParse({ ...minimal, ...change }).success;

  it("accepts a name and a base alone, and a theme with everything set", () => {
    expect(accepts({})).toBe(true);
    expect(accepts(FULL)).toBe(true);
  });

  it.each([
    ["a named colour", { colors: { light: { ...mona, card: "red" } } }],
    ["a short hex", { colors: { light: { ...mona, card: "#fff" } } }],
    [
      "a translucent hex",
      { colors: { light: { ...mona, card: "#ffffff80" } } },
    ],
    [
      "a declaration in a colour",
      { colors: { light: { ...mona, card: "#ffffff;color:red" } } },
    ],
    [
      "a mode with a colour missing",
      { colors: { light: { card: "#ffffff" } } },
    ],
    ["an unknown font", { fonts: { text: "comic-sans" } }],
    ["a code font for the text", { fonts: { text: "jetbrains-mono" } }],
    ["a headings font for the text", { fonts: { text: "cinzel" } }],
    ["a text font for the code", { fonts: { code: "inter" } }],
    ["an unknown base", { base: "copper" }],
    ["an unlisted radius", { radius: 5 }],
    ["a shadow over twice the base's", { shadow: 201 }],
    ["an empty name", { name: "" }],
    ["a blank name", { name: "  " }],
    ["a name over 40 characters", { name: "x".repeat(41) }],
    ["an id of another shape", { id: "mona" }],
  ])("refuses %s", (_name, change) => {
    expect(accepts(change)).toBe(false);
  });

  it("lets ten full themes fit in one preference", () => {
    const themes = Array.from({ length: 10 }, (_, i) => ({
      ...FULL,
      id: `custom-${"a".repeat(38)}${i}`,
      // Three bytes a character, the most a UTF-16 unit takes.
      name: `${"漢".repeat(39)}${i}`,
    }));
    expect(themes.every((it) => accepts(it))).toBe(true);

    const size = new TextEncoder().encode(JSON.stringify({ themes })).length;
    expect(size).toBeLessThan(USER_PREFERENCE_MAX_BYTES);
  });
});

describe("CustomThemes", () => {
  const identity = { id: "custom-1", name: "Copper" };
  const custom = (change: Partial<CustomTheme> = {}): CustomTheme => ({
    ...identity,
    base: "mona",
    ...change,
  });
  const LIGHT = {
    primary: "#aa5500",
    background: "#fff8f0",
    card: "#ffffff",
    sidebar: "#f5e8da",
    text: "#201510",
    mutedText: "#6b5a4e",
    border: "#e0d0c0",
    danger: "#c02020",
  };

  it.each(ThemeBases.IDS)("saves and sets nothing for %s unchanged", (id) => {
    const saved = CustomThemes.toSaved(identity, CustomThemes.ofBase(id));

    expect(saved).toEqual({ ...identity, base: id });
    const theme = CustomThemes.toUiTheme(saved);
    expect(theme.tokens).toEqual({ light: {}, dark: {} });
    expect(theme.fontHref).toBe(`/fonts/${id}.css`);
    expect(theme.fontHrefs).toBe(undefined);
  });

  it("keeps the mode left alone out of what is saved and set", () => {
    const settings = CustomThemes.ofBase("mona");
    const saved = CustomThemes.toSaved(identity, {
      ...settings,
      colors: { ...settings.colors, light: LIGHT },
    });

    expect(saved.colors).toEqual({ light: LIGHT });
    const { tokens } = CustomThemes.toUiTheme(saved);
    expect(tokens.dark).toEqual({});
    expect(tokens.light["--background"]).toBe("#fff8f0");
  });

  it("keeps the tabs of the theme it starts from (#Q6758)", () => {
    const tabsOf = (base: CustomTheme["base"]) =>
      CustomThemes.toUiTheme(custom({ base })).tabs;

    expect(tabsOf("default")).toBe("pill");
    expect(tabsOf("mona")).not.toBe("pill");
  });

  it("gives back the settings it saved", () => {
    const settings = CustomThemes.settings(custom(FULL));

    expect(CustomThemes.toSaved(identity, settings)).toEqual(custom(FULL));
  });

  it("derives a whole palette from the eight colours", () => {
    const { tokens } = CustomThemes.toUiTheme(
      custom({
        colors: {
          light: LIGHT,
          dark: { ...ThemeBases.get("mona").colors.dark, primary: "#ffcc88" },
        },
      }),
    );

    expect(tokens.light).toMatchObject({
      "--foreground": "#201510",
      "--card-foreground": "#201510",
      "--popover": "#ffffff",
      "--primary": "#aa5500",
      "--primary-foreground": "#ffffff",
      "--ring": "#aa5500",
      "--muted-foreground": "#6b5a4e",
      "--input": "#e0d0c0",
      "--danger-text": "#c02020",
      "--danger-foreground": "#ffffff",
      "--sidebar": "#f5e8da",
      "--sidebar-primary": "#aa5500",
      "--sidebar-border": "#e0d0c0",
    });
    // A step towards the text, near what Mona sets by hand (#212830).
    expect(tokens.dark["--secondary"]).toBe("#222830");
    expect(tokens.dark["--primary-foreground"]).toBe("#000000");
  });

  it("never sets the hover fills in light, where the kit washes them", () => {
    const dark = ThemeBases.get("mona").colors.dark;
    const { tokens } = CustomThemes.toUiTheme(
      custom({ colors: { light: LIGHT, dark: { ...dark, card: "#202020" } } }),
    );

    expect(tokens.light).not.toHaveProperty("--accent");
    expect(tokens.light).not.toHaveProperty("--sidebar-accent");
    expect(tokens.dark).toHaveProperty("--accent");
    expect(tokens.dark).toHaveProperty("--sidebar-accent");
  });

  describe("fonts", () => {
    const themeOf = (base: CustomTheme["base"], fonts: CustomTheme["fonts"]) =>
      CustomThemes.toUiTheme(custom({ base, fonts }));

    it("loads the changed family beside the base's own", () => {
      const theme = themeOf("mona", { code: "ibm-plex-mono" });

      expect(theme.fontHref).toBe("/fonts/mona.css");
      expect(theme.fontHrefs).toEqual(["/fonts/family-ibm-plex-mono.css"]);
      expect(theme.tokens.light).toEqual({
        "--font-mono": ThemeFonts.get("ibm-plex-mono")!.stack,
      });
      expect(theme.tokens.dark).toEqual(theme.tokens.light);
    });

    it("drops the base's stylesheet once none of its faces is left", () => {
      const theme = themeOf("mona", {
        text: "spectral",
        code: "ibm-plex-mono",
      });

      expect(theme.fontHref).toBe(undefined);
      expect(theme.fontHrefs).toEqual([
        "/fonts/family-spectral.css",
        "/fonts/family-ibm-plex-mono.css",
      ]);
    });

    it("gives headings that follow the text its weight and tracking", () => {
      expect(themeOf("mona", { text: "host-grotesk" }).tokens.light).toEqual({
        "--font-sans": ThemeFonts.get("host-grotesk")!.stack,
        "--heading-weight": "520",
        "--heading-tracking": "0",
      });
    });

    it("sets a heading face apart with its own weight and tracking", () => {
      expect(themeOf("mona", { heading: "cinzel" }).tokens.light).toEqual({
        "--font-heading": ThemeFonts.get("cinzel")!.stack,
        "--heading-weight": "700",
        "--heading-tracking": "0.08em",
      });
    });

    it("sets Lavandula's headings in the text face", () => {
      expect(themeOf("lavandula", { heading: "text" }).tokens.light).toEqual({
        "--font-heading": "var(--font-sans)",
        "--heading-weight": "initial",
        "--heading-tracking": "initial",
      });
    });

    it("keeps Winter's own tuning of Cinzel when its text changes", () => {
      expect(themeOf("winter", { text: "inter" }).tokens.light).toEqual({
        "--font-sans": ThemeFonts.get("inter")!.stack,
      });
    });
  });

  it("scales each mode's own shadow, never past opaque", () => {
    const { tokens } = CustomThemes.toUiTheme(custom({ shadow: 200 }));

    expect(tokens.light).toEqual({
      "--shadow-alpha": "0.1",
      "--shadow-scale": "2",
    });
    expect(tokens.dark).toEqual({
      "--shadow-alpha": "1",
      "--shadow-scale": "2",
    });
  });

  it("gives the radius, the case of headings and the effects", () => {
    const theme = CustomThemes.toUiTheme(
      custom({
        base: "lavandula",
        radius: 0,
        uppercaseHeadings: false,
        glow: false,
      }),
    );

    expect(theme.tokens.light).toEqual({
      "--radius": "0rem",
      "--heading-transform": "none",
    });
    expect(theme.glow).toBe(false);
    expect(theme.texture).toBe(true);
  });

  it("lets a theme based on Tangor turn the sheen on, and keeps Tangor's without a choice", () => {
    const tangor = { id: "custom-t", name: "T", base: "tangor" } as const;

    expect(CustomThemes.toUiTheme(tangor).sheen).toBe(false);
    expect(CustomThemes.toUiTheme({ ...tangor, sheen: true }).sheen).toBe(true);
    expect(
      CustomThemes.toSaved(tangor, {
        ...CustomThemes.ofBase("tangor"),
        sheen: true,
      }),
    ).toEqual({ ...tangor, sheen: true });
  });

  it("takes the picker's swatch from both modes", () => {
    const { dark } = ThemeBases.get("mona").colors;

    expect(
      CustomThemes.toUiTheme(custom({ colors: { light: LIGHT } })).swatch,
    ).toEqual(["#aa5500", dark.primary, "#fff8f0", dark.card]);
  });

  it("measures the text, the muted text and the links", () => {
    const [text, muted, primary] = CustomThemes.contrast({
      ...LIGHT,
      background: "#ffffff",
      text: "#000000",
      mutedText: "#777777",
      primary: "#767676",
    });

    expect(text).toMatchObject({ pair: "text", ratio: 21, enough: true });
    expect(muted!.pair).toBe("mutedText");
    expect(muted!.ratio).toBeCloseTo(4.48, 2);
    expect(muted!.enough).toBe(false);
    expect(primary!.pair).toBe("primary");
    expect(primary!.ratio).toBeCloseTo(4.54, 2);
    expect(primary!.enough).toBe(true);
  });

  it("gives a preview every token a changed mode sets", () => {
    const settings = CustomThemes.settings(custom(FULL));
    const { tokens } = CustomThemes.toUiTheme(custom(FULL));

    for (const mode of ["light", "dark"] as const) {
      const preview = CustomThemes.previewTokens(settings, mode);
      const { "--font-heading": _heading, ...rest } = tokens[mode];
      expect(preview).toMatchObject(rest);
      const untouched = CustomThemes.previewTokens(
        CustomThemes.ofBase("default"),
        mode,
      );
      expect(Object.keys(untouched).sort()).toEqual(
        Object.keys(preview).sort(),
      );
    }
  });
});

describe("HexColors.parse", () => {
  it("reads a colour as it is typed, and nothing that is not one yet", () => {
    expect(HexColors.parse(" #1A2b3C ")).toBe("#1a2b3c");
    expect(HexColors.parse("1a2b3c")).toBe("#1a2b3c");
    expect(HexColors.parse("#abc")).toBe("#aabbcc");
    for (const text of ["", "#", "#ab", "#abcd", "#12345g", "red"]) {
      expect(HexColors.parse(text)).toBeUndefined();
    }
  });
});
