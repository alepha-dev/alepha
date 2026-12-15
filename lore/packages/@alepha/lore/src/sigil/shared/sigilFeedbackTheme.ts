/**
 * The colours of the floating feedback button.
 *
 * Named presets rather than a free colour. The value ends up in a stylesheet on
 * a third-party page, and a preset is the one form of it that needs no
 * sanitising: {@link sigilFeedbackThemeOf} maps anything unrecognised back to
 * the default, so nothing an operator (or anyone else) typed is ever written
 * into CSS. A preset also carries what a single colour cannot: its hover shade,
 * its focus ring and a label colour with enough contrast.
 *
 * - `indigo`: the colour the button has always had.
 * - `red`: for an app whose own accent is red.
 * - `ink`: near black, for a button that should not compete with the page.
 * - `light`: white with a hairline border, the quietest of the four.
 */
export type SigilFeedbackTheme = "indigo" | "red" | "ink" | "light";

export const SIGIL_FEEDBACK_THEMES: SigilFeedbackTheme[] = [
  "indigo",
  "red",
  "ink",
  "light",
];

export const SIGIL_FEEDBACK_THEME_DEFAULT: SigilFeedbackTheme = "indigo";

/**
 * One theme's colours, as the button's stylesheet sets them: its fill, its
 * hover shade, its label, its focus ring and the hairline inside its edge.
 */
export interface SigilFeedbackThemeColors {
  bg: string;
  hover: string;
  fg: string;
  ring: string;
  edge: string;
}

/**
 * Every theme's colours, in one place: the button's stylesheet is written
 * from it, and a settings page that shows a swatch of a theme reads its `bg`
 * here, so the two never drift. Constants only: nothing from an
 * app's config ever reaches the stylesheet.
 */
export const SIGIL_FEEDBACK_THEME_COLORS: Record<
  SigilFeedbackTheme,
  SigilFeedbackThemeColors
> = {
  indigo: {
    bg: "#4f46e5",
    hover: "#4338ca",
    fg: "#ffffff",
    ring: "rgba(79, 70, 229, 0.45)",
    edge: "rgba(255, 255, 255, 0.18)",
  },
  red: {
    bg: "#dc2626",
    hover: "#b91c1c",
    fg: "#ffffff",
    ring: "rgba(220, 38, 38, 0.45)",
    edge: "rgba(255, 255, 255, 0.18)",
  },
  ink: {
    bg: "#18181b",
    hover: "#27272a",
    fg: "#ffffff",
    ring: "rgba(113, 113, 122, 0.6)",
    edge: "rgba(255, 255, 255, 0.14)",
  },
  light: {
    bg: "#ffffff",
    hover: "#f4f4f5",
    fg: "#18181b",
    ring: "rgba(113, 113, 122, 0.5)",
    edge: "rgba(0, 0, 0, 0.12)",
  },
};

/**
 * Narrow an arbitrary string to a theme, falling back to the default.
 *
 * `undefined` is the normal case: an app that sets no
 * `SIGIL_CONFIG.feedbackButtonTheme` keeps indigo.
 */
export const sigilFeedbackThemeOf = (
  value: string | undefined,
): SigilFeedbackTheme =>
  SIGIL_FEEDBACK_THEMES.includes(value as SigilFeedbackTheme)
    ? (value as SigilFeedbackTheme)
    : SIGIL_FEEDBACK_THEME_DEFAULT;
