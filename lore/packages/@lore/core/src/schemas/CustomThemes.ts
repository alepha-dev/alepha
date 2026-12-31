import type { UiTheme } from "alepha/react/ui";

import type { CustomTheme } from "./customThemeSchema.ts";
import { HexColors } from "./HexColors.ts";
import { type ThemeBase, type ThemeBaseId, ThemeBases } from "./ThemeBases.ts";
import type { ThemeColors } from "./themeColorsSchema.ts";
import { type ThemeFont, type ThemeFontId, ThemeFonts } from "./ThemeFonts.ts";

export type ThemeMode = "light" | "dark";

/**
 * A custom theme with nothing left out: the base's values where the theme
 * changes none. What the dialog's fields and its preview show.
 */
export interface CustomThemeSettings {
  base: ThemeBaseId;
  colors: Record<ThemeMode, ThemeColors>;
  fonts: {
    text: ThemeFontId;
    heading: ThemeFontId | "text";
    code: ThemeFontId;
  };
  radius: number;
  shadow: number;
  texture: boolean;
  glow: boolean;
  sheen: boolean;
  uppercaseHeadings: boolean;
}

/**
 * One pair of colours a reader has to tell apart.
 */
export interface ThemeContrast {
  pair: "text" | "mutedText" | "primary";
  ratio: number;
  /**
   * Whether it reaches WCAG AA for text, 4.5:1.
   */
  enough: boolean;
}

type Tokens = Record<string, string>;

/**
 * What a member sets in the Custom theme dialog, turned into the theme the
 * page paints (`UiTheme`), and back into the little that is saved.
 */
export class CustomThemes {
  public static readonly CONTRAST_AA = 4.5;

  /**
   * The settings of a built-in theme, unchanged.
   */
  public static ofBase(id: string): CustomThemeSettings {
    const base = ThemeBases.get(id);
    return {
      base: base.id,
      colors: {
        light: { ...base.colors.light },
        dark: { ...base.colors.dark },
      },
      fonts: { ...base.fonts },
      radius: base.radius,
      shadow: 100,
      texture: base.texture,
      glow: base.glow,
      sheen: base.sheen,
      uppercaseHeadings: base.uppercaseHeadings,
    };
  }

  /**
   * The whole settings of a saved theme.
   */
  public static settings(theme: CustomTheme): CustomThemeSettings {
    const base = CustomThemes.ofBase(theme.base);
    return {
      base: base.base,
      colors: {
        light: theme.colors?.light ?? base.colors.light,
        dark: theme.colors?.dark ?? base.colors.dark,
      },
      fonts: {
        text: theme.fonts?.text ?? base.fonts.text,
        heading: theme.fonts?.heading ?? base.fonts.heading,
        code: theme.fonts?.code ?? base.fonts.code,
      },
      radius: theme.radius ?? base.radius,
      shadow: theme.shadow ?? base.shadow,
      texture: theme.texture ?? base.texture,
      glow: theme.glow ?? base.glow,
      sheen: theme.sheen ?? base.sheen,
      uppercaseHeadings: theme.uppercaseHeadings ?? base.uppercaseHeadings,
    };
  }

  /**
   * What is saved of the settings: only what differs from the base.
   */
  public static toSaved(
    identity: Pick<CustomTheme, "id" | "name">,
    settings: CustomThemeSettings,
  ): CustomTheme {
    const base = CustomThemes.ofBase(settings.base);
    const colors = CustomThemes.changes(settings.colors, base.colors);
    const fonts = CustomThemes.changes(settings.fonts, base.fonts);
    const { colors: _c, fonts: _f, base: _b, ...rest } = settings;
    return {
      id: identity.id,
      name: identity.name,
      base: settings.base,
      ...(colors && { colors }),
      ...(fonts && { fonts }),
      ...CustomThemes.changes(rest, base),
    } as CustomTheme;
  }

  /**
   * Whether anything differs from the base.
   */
  public static isChanged(settings: CustomThemeSettings): boolean {
    const {
      id: _i,
      name: _n,
      base: _b,
      ...changes
    } = CustomThemes.toSaved({ id: "", name: "" }, settings);
    return Object.keys(changes).length > 0;
  }

  /**
   * The theme the page paints: the base's class, and the tokens of what the
   * member changed over it.
   */
  public static toUiTheme(
    theme: CustomTheme,
  ): UiTheme & Required<Pick<UiTheme, "base" | "tokens">> {
    const base = ThemeBases.get(theme.base);
    const settings = CustomThemes.settings(theme);
    const shape = CustomThemes.shapeTokens(settings, base);
    const mode = (it: ThemeMode): Tokens => ({
      ...(theme.colors?.[it] && CustomThemes.colorTokens(theme.colors[it], it)),
      ...shape,
      ...(settings.shadow !== 100 &&
        CustomThemes.shadowTokens(settings, base, it)),
    });
    return {
      id: theme.id,
      label: theme.name,
      base: base.id,
      swatch: CustomThemes.swatch(settings),
      ...CustomThemes.stylesheets(settings, base),
      texture: settings.texture,
      glow: settings.glow,
      sheen: settings.sheen,
      tabs: base.tabs,
      tokens: { light: mode("light"), dark: mode("dark") },
    };
  }

  /**
   * Every token the preview reads, whether the base sets it or the member:
   * one left out would take the value of the page around it.
   */
  public static previewTokens(
    settings: CustomThemeSettings,
    mode: ThemeMode,
  ): Tokens {
    const base = ThemeBases.get(settings.base);
    const { text, heading, code } = CustomThemes.faces(settings);
    return {
      ...CustomThemes.colorTokens(settings.colors[mode], mode),
      "--font-sans": text.stack,
      "--font-heading": heading.stack,
      "--font-mono": code.stack,
      ...CustomThemes.headingTokens(settings, base),
      "--heading-transform": settings.uppercaseHeadings ? "uppercase" : "none",
      "--radius": CustomThemes.radius(settings),
      ...CustomThemes.shadowTokens(settings, base, mode),
    };
  }

  /**
   * The stylesheets of the three faces, one each: what a preview loads, on a
   * page whose own theme may hold none of them.
   */
  public static previewStylesheets(settings: CustomThemeSettings): string[] {
    const { text, heading, code } = CustomThemes.faces(settings);
    return [...new Set([text.href, heading.href, code.href])];
  }

  /**
   * How the colours read, for one mode. The primary colour is measured as
   * text because Lore draws its links in it; a button's label is black or
   * white, whichever reads best, and always passes.
   */
  public static contrast(colors: ThemeColors): ThemeContrast[] {
    const measure = (
      pair: ThemeContrast["pair"],
      surface: string,
    ): ThemeContrast => {
      const ratio = HexColors.contrast(colors[pair], surface);
      return { pair, ratio, enough: ratio >= CustomThemes.CONTRAST_AA };
    };
    return [
      measure("text", colors.background),
      measure("mutedText", colors.card),
      measure("primary", colors.card),
    ];
  }

  /**
   * The picker's four squares, by the rule `ThemesProvider` follows: light
   * primary, dark primary, light page, dark card.
   */
  public static swatch(settings: CustomThemeSettings): string[] {
    const { light, dark } = settings.colors;
    return [light.primary, dark.primary, light.background, dark.card];
  }

  /**
   * The eight colours and what follows from them. The steps are Mona's: a
   * quiet surface is 6% of the text over the card, a hovered one in dark 10%.
   *
   * ⚠️ `--accent` and `--sidebar-accent` in dark only. In light `@alepha/ui`
   * sets both to its hover wash under `:root:not(.dark)`, and an inline value
   * would beat it.
   */
  protected static colorTokens(colors: ThemeColors, mode: ThemeMode): Tokens {
    const quiet = HexColors.mix(colors.card, colors.text, 0.06);
    const onPrimary = HexColors.readable(colors.primary);
    return {
      "--background": colors.background,
      "--foreground": colors.text,
      "--card": colors.card,
      "--card-foreground": colors.text,
      "--popover": colors.card,
      "--popover-foreground": colors.text,
      "--primary": colors.primary,
      "--primary-foreground": onPrimary,
      "--secondary": quiet,
      "--secondary-foreground": colors.text,
      "--muted": quiet,
      "--muted-foreground": colors.mutedText,
      ...(mode === "dark" && {
        "--accent": HexColors.mix(colors.card, colors.text, 0.1),
        "--sidebar-accent": HexColors.mix(colors.sidebar, colors.text, 0.12),
      }),
      "--accent-foreground": colors.text,
      "--danger": colors.danger,
      "--danger-text": colors.danger,
      "--danger-foreground": HexColors.readable(colors.danger),
      "--border": colors.border,
      "--input": colors.border,
      "--ring": colors.primary,
      "--sidebar": colors.sidebar,
      "--sidebar-foreground": colors.text,
      "--sidebar-primary": colors.primary,
      "--sidebar-primary-foreground": onPrimary,
      "--sidebar-accent-foreground": colors.text,
      "--sidebar-border": colors.border,
      "--sidebar-ring": colors.primary,
    };
  }

  /**
   * The faces, the radius and the case of the headings, when the member
   * changed them. The same in both modes.
   */
  protected static shapeTokens(
    settings: CustomThemeSettings,
    base: ThemeBase,
  ): Tokens {
    const { fonts } = settings;
    const { text, heading, code } = CustomThemes.faces(settings);
    return {
      ...(fonts.text !== base.fonts.text && { "--font-sans": text.stack }),
      ...(fonts.heading !== base.fonts.heading && {
        "--font-heading":
          fonts.heading === "text" ? "var(--font-sans)" : heading.stack,
      }),
      ...(fonts.code !== base.fonts.code && { "--font-mono": code.stack }),
      // The face the headings end up in, which a new text face changes too
      // when they are the same as the text.
      ...(heading.id !== CustomThemes.faces(base).heading.id &&
        CustomThemes.headingTokens(settings, base)),
      ...(settings.uppercaseHeadings !== base.uppercaseHeadings && {
        "--heading-transform": settings.uppercaseHeadings
          ? "uppercase"
          : "none",
      }),
      ...(settings.radius !== base.radius && {
        "--radius": CustomThemes.radius(settings),
      }),
    };
  }

  /**
   * The weight and tracking of the heading face, from the list, unless it is
   * the base's own, which the base has tuned.
   */
  protected static headingTokens(
    settings: CustomThemeSettings,
    base: ThemeBase,
  ): Tokens {
    const { heading } = CustomThemes.faces(settings);
    const own =
      heading.id === CustomThemes.faces(base).heading.id
        ? base.heading
        : heading.heading;
    return {
      "--heading-weight": own?.weight ?? "initial",
      "--heading-tracking": own?.tracking ?? "initial",
    };
  }

  /**
   * `--shadow-alpha` is the strength of `.shadow`, tinted by the theme;
   * `--shadow-scale` multiplies the one of `shadow-sm` and larger, which every
   * theme shares (`apps/lore/src/main.css`, #Q6645).
   */
  protected static shadowTokens(
    settings: CustomThemeSettings,
    base: ThemeBase,
    mode: ThemeMode,
  ): Tokens {
    const alpha = (base.shadowAlpha[mode] * settings.shadow) / 100;
    return {
      "--shadow-alpha": String(Math.min(1, Math.round(alpha * 1000) / 1000)),
      "--shadow-scale": String(settings.shadow / 100),
    };
  }

  protected static radius(settings: CustomThemeSettings): string {
    return `${settings.radius / 16}rem`;
  }

  /**
   * The base's stylesheet while one of its faces is kept, and one for each
   * face that is not.
   */
  protected static stylesheets(
    settings: CustomThemeSettings,
    base: ThemeBase,
  ): Pick<UiTheme, "fontHref" | "fontHrefs"> {
    const mine = CustomThemes.faces(settings);
    const theirs = CustomThemes.faces(base);
    const roles = ["text", "heading", "code"] as const;
    const changed = roles.filter((it) => mine[it].id !== theirs[it].id);
    return {
      ...(changed.length < roles.length && { fontHref: base.fontHref }),
      ...(changed.length > 0 && {
        fontHrefs: [...new Set(changed.map((it) => mine[it].href))],
      }),
    };
  }

  /**
   * The family each role ends up in.
   */
  protected static faces(
    of: Pick<CustomThemeSettings, "fonts">,
  ): Record<"text" | "heading" | "code", ThemeFont> {
    const { text, heading, code } = of.fonts;
    const font = (id: ThemeFontId) => ThemeFonts.get(id) ?? ThemeFonts.ALL[0]!;
    return {
      text: font(text),
      heading: font(heading === "text" ? text : heading),
      code: font(code),
    };
  }

  /**
   * The fields of `mine` whose value is not the one in `base`, or `undefined`
   * when there is none.
   */
  protected static changes<T extends object>(
    mine: T,
    base: { [K in keyof T]: unknown },
  ): Partial<T> | undefined {
    const entries = Object.entries(mine).filter(
      ([key, value]) =>
        !CustomThemes.same(value, (base as Record<string, unknown>)[key]),
    );
    return entries.length > 0
      ? (Object.fromEntries(entries) as Partial<T>)
      : undefined;
  }

  /**
   * One level deep, which is as deep as a setting goes (a mode's colours),
   * whatever the order of its fields.
   */
  protected static same(a: unknown, b: unknown): boolean {
    if (a === null || b === null) return a === b;
    if (typeof a !== "object" || typeof b !== "object") return a === b;
    const left = Object.entries(a);
    return (
      left.length === Object.keys(b).length &&
      left.every(
        ([key, value]) => (b as Record<string, unknown>)[key] === value,
      )
    );
  }
}
