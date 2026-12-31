import type { ThemeColors } from "./themeColorsSchema.ts";
import type { ThemeFontId } from "./ThemeFonts.ts";

export type ThemeBaseId =
  | "default"
  | "forest"
  | "lavandula"
  | "winter"
  | "tangor"
  | "mona";

/**
 * A built-in theme as a custom one starts from it: what its CSS sets, in the
 * terms the Custom theme dialog speaks.
 */
export interface ThemeBase {
  id: ThemeBaseId;
  /**
   * The stylesheet holding its three faces.
   */
  fontHref: string;
  colors: { light: ThemeColors; dark: ThemeColors };
  /**
   * `heading: "text"` sets the headings in the text face.
   */
  fonts: {
    text: ThemeFontId;
    heading: ThemeFontId | "text";
    code: ThemeFontId;
  };
  /**
   * `--heading-weight` and `--heading-tracking` as it sets them.
   */
  heading: { weight: string; tracking: string };
  /**
   * `--radius`, in pixels.
   */
  radius: number;
  /**
   * `--shadow-alpha`, which each mode may set.
   */
  shadowAlpha: { light: number; dark: number };
  texture: boolean;
  glow: boolean;
  sheen: boolean;
  /**
   * How it draws a page's tabs, which a custom theme keeps.
   */
  tabs: "folder" | "pill";
  uppercaseHeadings: boolean;
}

/**
 * The built-in themes a custom one can start from, in the picker's order.
 *
 * The source stays the CSS, `apps/lore/src/main.css` over `@alepha/ui`'s
 * `styles.css`, and `ThemesProvider`: these are its values as `#rrggbb` (a
 * translucent border flattened over the card), which a colour field can show.
 * `apps/lore/test/theme-bases.spec.ts` fails when the two part.
 */
export class ThemeBases {
  public static readonly ALL: readonly ThemeBase[] = [
    {
      id: "default",
      fontHref: "/fonts/default.css",
      colors: {
        light: {
          primary: "#2d72d2",
          background: "#f8f8f8",
          card: "#ffffff",
          sidebar: "#fafafa",
          text: "#0a0a0a",
          mutedText: "#6c6c6c",
          border: "#d9d9d9",
          danger: "#cd4246",
        },
        dark: {
          primary: "#2d72d2",
          background: "#0a0a0a",
          card: "#171717",
          sidebar: "#171717",
          text: "#fafafa",
          mutedText: "#a1a1a1",
          border: "#3a3a3a",
          danger: "#cd4246",
        },
      },
      fonts: { text: "inter", heading: "text", code: "jetbrains-mono" },
      heading: { weight: "initial", tracking: "initial" },
      radius: 10,
      shadowAlpha: { light: 0.08, dark: 0.08 },
      texture: true,
      glow: true,
      sheen: true,
      tabs: "pill",
      uppercaseHeadings: false,
    },
    {
      id: "forest",
      fontHref: "/fonts/forest.css",
      colors: {
        light: {
          primary: "#146720",
          background: "#ebf3e7",
          card: "#f9fdf8",
          sidebar: "#deebd8",
          text: "#132a14",
          mutedText: "#516c4b",
          border: "#b3c9a8",
          danger: "#bb061e",
        },
        dark: {
          primary: "#53a640",
          background: "#051609",
          card: "#0c2310",
          sidebar: "#0c2310",
          text: "#d5e4c8",
          mutedText: "#92a67f",
          border: "#1e3b1f",
          danger: "#ff6467",
        },
      },
      fonts: { text: "spectral", heading: "text", code: "ibm-plex-mono" },
      heading: { weight: "600", tracking: "0" },
      radius: 16,
      shadowAlpha: { light: 0.14, dark: 0.14 },
      texture: true,
      glow: true,
      sheen: true,
      tabs: "folder",
      uppercaseHeadings: false,
    },
    {
      id: "lavandula",
      fontHref: "/fonts/lavandula.css",
      colors: {
        light: {
          primary: "#683ecf",
          background: "#f1eefd",
          card: "#fbf8ff",
          sidebar: "#e9e4fe",
          text: "#1d1833",
          mutedText: "#625c89",
          border: "#c3bfe3",
          danger: "#cc272e",
        },
        dark: {
          primary: "#9b76ff",
          background: "#0d0a1d",
          card: "#181330",
          sidebar: "#181330",
          text: "#e4e2f8",
          mutedText: "#9d9abc",
          border: "#312755",
          danger: "#ff6467",
        },
      },
      fonts: { text: "geist", heading: "cinzel", code: "jetbrains-mono" },
      heading: { weight: "700", tracking: "0.08em" },
      radius: 4,
      shadowAlpha: { light: 0.22, dark: 0.22 },
      texture: true,
      glow: true,
      sheen: true,
      tabs: "folder",
      uppercaseHeadings: true,
    },
    {
      id: "winter",
      fontHref: "/fonts/winter.css",
      colors: {
        light: {
          primary: "#006aa8",
          background: "#eef7fc",
          card: "#f7fdff",
          sidebar: "#d9ebf7",
          text: "#0d1e2f",
          mutedText: "#506679",
          border: "#afc8d8",
          danger: "#cc272e",
        },
        dark: {
          primary: "#00aee9",
          background: "#06131e",
          card: "#0b1f2e",
          sidebar: "#0b1f2e",
          text: "#d5e8f3",
          mutedText: "#8da9ba",
          border: "#18364a",
          danger: "#ff6467",
        },
      },
      fonts: {
        text: "ibm-plex-sans",
        heading: "cinzel",
        code: "jetbrains-mono",
      },
      heading: { weight: "500", tracking: "0.03em" },
      radius: 6,
      shadowAlpha: { light: 0.16, dark: 0.16 },
      texture: true,
      glow: true,
      sheen: true,
      tabs: "folder",
      uppercaseHeadings: false,
    },
    {
      id: "tangor",
      fontHref: "/fonts/tangor.css",
      colors: {
        light: {
          primary: "#1f6fc9",
          background: "#ffffff",
          card: "#ffffff",
          sidebar: "#fafafa",
          text: "#1a1a1a",
          mutedText: "#636363",
          border: "#e0e0e0",
          danger: "#b91c1e",
        },
        dark: {
          primary: "#559bea",
          background: "#191919",
          card: "#1f1f1f",
          sidebar: "#1f1f1f",
          text: "#efefef",
          mutedText: "#9c9c9c",
          border: "#3a3a3a",
          danger: "#ff6467",
        },
      },
      fonts: { text: "host-grotesk", heading: "text", code: "ibm-plex-mono" },
      heading: { weight: "520", tracking: "0" },
      radius: 8,
      shadowAlpha: { light: 0.06, dark: 0.24 },
      texture: false,
      glow: false,
      sheen: false,
      tabs: "folder",
      uppercaseHeadings: false,
    },
    {
      id: "mona",
      fontHref: "/fonts/mona.css",
      colors: {
        light: {
          primary: "#0169da",
          background: "#f6f8fa",
          card: "#ffffff",
          sidebar: "#eff2f5",
          text: "#1f2328",
          mutedText: "#59636e",
          border: "#d1d9e0",
          danger: "#cf232c",
        },
        dark: {
          primary: "#4493f8",
          background: "#0d1117",
          card: "#151b23",
          sidebar: "#010409",
          text: "#f0f6fc",
          mutedText: "#9198a1",
          border: "#3d444d",
          danger: "#f85149",
        },
      },
      fonts: { text: "mona-sans", heading: "text", code: "jetbrains-mono" },
      heading: { weight: "600", tracking: "-0.01em" },
      radius: 6,
      shadowAlpha: { light: 0.05, dark: 0.6 },
      texture: true,
      glow: true,
      sheen: true,
      tabs: "folder",
      uppercaseHeadings: false,
    },
  ];

  public static readonly IDS = ThemeBases.ALL.map((it) => it.id);

  /**
   * The base of that id, or the default theme.
   */
  public static get(id: string): ThemeBase {
    return ThemeBases.ALL.find((it) => it.id === id) ?? ThemeBases.ALL[0]!;
  }
}
