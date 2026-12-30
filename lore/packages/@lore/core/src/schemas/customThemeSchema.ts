import { type Infer, z } from "alepha";

import { ThemeBases } from "./ThemeBases.ts";
import { themeColorsSchema } from "./themeColorsSchema.ts";
import { ThemeFonts } from "./ThemeFonts.ts";

/**
 * The corner radii offered, in pixels. The built-in themes use every one but
 * 0.
 */
export const THEME_RADII = [0, 4, 6, 8, 10, 16] as const;

export const THEME_NAME_MAX_LENGTH = 40;

/**
 * The most a shadow can be, as a percentage of the base's.
 */
export const THEME_SHADOW_MAX = 200;

/**
 * A custom theme as it is saved: its name, the built-in theme it starts from,
 * and ONLY what differs from it. A setting left out is the base's, so a later
 * fix to the base reaches the theme.
 *
 * Closed on purpose, since this becomes a style on every page: a colour is
 * `#rrggbb`, a font and a radius come from a list, and the name is only ever
 * shown as text.
 */
export const customThemeSchema = z.object({
  /**
   * What the `alepha-ui` cookie names. Kept through a rename.
   */
  id: z.string().regex(/^custom-[a-z0-9-]{1,40}$/),
  /**
   * Unique among a member's themes: the saved list is keyed by it.
   */
  name: z
    .string()
    .min(1)
    .max(THEME_NAME_MAX_LENGTH)
    .regex(/^\S(.*\S)?$/),
  base: z.enum(ThemeBases.IDS),
  /**
   * A mode is there whole or not at all: its eight colours are the base's
   * together, or the theme's.
   */
  colors: z
    .object({
      light: themeColorsSchema.optional(),
      dark: themeColorsSchema.optional(),
    })
    .optional(),
  fonts: z
    .object({
      text: z.enum(ThemeFonts.forRole("text").map((it) => it.id)).optional(),
      /**
       * `"text"`: the same as the text.
       */
      heading: z
        .enum(["text", ...ThemeFonts.forRole("heading").map((it) => it.id)])
        .optional(),
      code: z.enum(ThemeFonts.forRole("code").map((it) => it.id)).optional(),
    })
    .optional(),
  radius: z.literal(THEME_RADII).optional(),
  /**
   * A percentage of the base's own shadow, which is not the same in light and
   * in dark.
   */
  shadow: z.integer().min(0).max(THEME_SHADOW_MAX).optional(),
  texture: z.boolean().optional(),
  glow: z.boolean().optional(),
  /**
   * The light along the top of solid buttons.
   */
  sheen: z.boolean().optional(),
  uppercaseHeadings: z.boolean().optional(),
});

export type CustomTheme = Infer<typeof customThemeSchema>;
