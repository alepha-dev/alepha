import { type Infer, z } from "alepha";

const color = z.string().regex(/^#[0-9a-f]{6}$/);

/**
 * The eight colours a custom theme is asked for, for one color mode. Every
 * other colour is derived from them (`CustomThemes`).
 *
 * `#rrggbb` in lower case and nothing else: these are values a style is made
 * of.
 */
export const themeColorsSchema = z.object({
  primary: color,
  background: color,
  card: color,
  sidebar: color,
  text: color,
  mutedText: color,
  border: color,
  danger: color,
});

export type ThemeColors = Infer<typeof themeColorsSchema>;
