import { type Infer, z } from "alepha";

/**
 * One theme the user can pick: an entry of `uiThemeListAtom`, and what the
 * browser keeps of a custom one (`UiThemeStorage`).
 */
export const uiThemeSchema = z.object({
  /**
   * Stable id stored in `uiAtom.theme`. Mapped to a CSS class on `<html>`,
   * unless the theme has a `base`.
   */
  id: z.string(),
  /**
   * Human-readable label shown in the picker.
   */
  label: z.string(),
  /**
   * Optional 4-color preview swatch in 2×2 order (TL, TR, BL, BR). Any
   * CSS-valid color string.
   */
  swatch: z.array(z.string()).min(4).max(4).optional(),
  /**
   * Optional stylesheet URL (typically Google Fonts) injected by
   * `<ColorScheme/>` as a single `<link>` when the theme is selected.
   */
  fontHref: z.string().optional(),
  /**
   * More stylesheets, beside `fontHref`: one per font family, for a theme
   * that mixes them. Each is a path on this site (`/fonts/inter.css`): any
   * other one is left out.
   */
  fontHrefs: z.array(z.string()).optional(),
  /**
   * `false` turns off the app's background texture (dots, a grid, a
   * lattice) under this theme: `<html>` carries
   * `data-theme-texture="off"`, for the app's CSS to read. Left out, the
   * texture is drawn.
   */
  texture: z.boolean().optional(),
  /**
   * `false` turns off the app's decorative glow under this theme:
   * `<html>` carries `data-theme-glow="off"`, for the app's CSS to read.
   * Left out, the glow is drawn.
   */
  glow: z.boolean().optional(),
  /**
   * `false` draws solid buttons flat under this theme, without the light
   * along their top: `<html>` carries `data-theme-sheen="off"`, for the
   * app's CSS to read. Left out, buttons keep it.
   */
  sheen: z.boolean().optional(),
  /**
   * How a page's tabs are drawn under this theme, for a component that
   * follows it (`PlateLayout` of `@alepha/ui`): `folder` is a band of tiles,
   * the active one opening into the page, `pill` a slim bar of rounded
   * buttons. Left out, the component's own default.
   */
  tabs: z.enum(["folder", "pill"]).optional(),
  /**
   * The id of the theme this one starts from. With it, the theme is a
   * custom one, made by a user, with no class in any stylesheet: `<html>`
   * carries the base's class and `data-theme-custom`, and `tokens` go over
   * it.
   */
  base: z
    .string()
    .regex(/^[\w-]+$/)
    .optional(),
  /**
   * What the theme changes of its `base`: CSS custom properties and their
   * values, for each resolved color mode. An empty mode is the base's own.
   */
  tokens: z
    .object({
      light: z.record(z.string(), z.string()),
      dark: z.record(z.string(), z.string()),
    })
    .optional(),
});

export type UiTheme = Infer<typeof uiThemeSchema>;
