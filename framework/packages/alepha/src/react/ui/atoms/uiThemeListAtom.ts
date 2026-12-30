import { $atom, type Infer, z } from "alepha";

/**
 * Available themes the user can pick from. Apps populate this atom on boot
 * (e.g. `alepha.store.set(uiThemeListAtom, MY_THEMES)`); UI consumers like
 * `<ButtonTheme/>` read it to render a picker. The selected theme id is
 * persisted separately in `uiAtom.theme`.
 *
 * Defaults to a single `"default"` entry so the registry stays usable when
 * an app doesn't declare its own list.
 */
export const uiThemeListAtom = $atom({
  name: "alepha.react.ui.themes",
  schema: z.array(
    z.object({
      /**
       * Stable id stored in `uiAtom.theme`. Mapped to a CSS class on `<html>`.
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
    }),
  ),
  default: [{ id: "default", label: "Default" }],
});

export type UiThemeList = Infer<typeof uiThemeListAtom.schema>;
export type UiTheme = UiThemeList[number];
