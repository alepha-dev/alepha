import { useAlepha, useStore } from "alepha/react";
import { useEffect, useMemo, useSyncExternalStore } from "react";

import { uiThemeListAtom } from "../atoms/uiThemeListAtom.ts";
import { UiThemePainter } from "../helpers/UiThemePainter.ts";
import { useColorMode } from "../hooks/useColorMode.ts";
import { useTheme } from "../hooks/useTheme.ts";
import { useVisionMode } from "../hooks/useVisionMode.ts";
import { UiThemeStorage } from "../services/UiThemeStorage.ts";

const never = () => () => {};

/**
 * Applies `class="dark"`, an optional theme palette class (`theme-<name>`)
 * and the vision mode (the class `cvd` and `data-vision`) to the document
 * root, syncing whenever the underlying atom mutates. Also injects the active theme's `fontHref` stylesheet as a
 * single `<link id="alepha-theme-fonts">` in `<head>`, swapping it when the
 * theme changes and removing it when the theme declares no font, and one more
 * link for each of its `fontHrefs`.
 *
 * A theme declaring `texture: false`, `glow: false` or `sheen: false` marks
 * the root with `data-theme-texture="off"`, `data-theme-glow="off"` or
 * `data-theme-sheen="off"`, so the app's CSS can leave the decoration out.
 *
 * A custom theme (one with a `base`) puts its base's class on the root, marks
 * it `data-theme-custom`, and sets its own `tokens` as inline custom
 * properties. While the theme list does not hold it, it is read from the
 * browser's copy (`UiThemeStorage`), the one the boot script painted.
 *
 * Mount once near the root of your tree (typically inside the layout).
 *
 * The font link lives here rather than in `<ButtonTheme/>` because a picker
 * only renders on pages that show one: mounted there, a theme's colors
 * applied everywhere while its font loaded nowhere but the pages with a
 * toolbar, and `--font-display` silently fell back down its stack on the
 * rest. This component is already the one an app mounts unconditionally.
 *
 * @example
 * <ColorScheme />
 */
export const ColorScheme = () => {
  const { mode, resolved } = useColorMode();
  const { theme } = useTheme();
  const { vision } = useVisionMode();
  const [list] = useStore(uiThemeListAtom);
  const alepha = useAlepha();

  // False on the hydration pass, where the hooks above answer the defaults
  // and not this visitor's preferences: painting those would undo the boot
  // script, and take away font stylesheets only to load them again.
  const settled = useSyncExternalStore(
    never,
    () => true,
    () => false,
  );

  const active = useMemo(() => {
    if (!settled) return undefined;
    const themes = list ?? [];
    const listed = themes.find((it) => it.id === theme);
    if (listed) return listed;
    // Registered with the boot script: without it, there is no copy to keep.
    const stored = alepha.has(UiThemeStorage)
      ? alepha.inject(UiThemeStorage).read()?.theme
      : undefined;
    return stored?.id === theme ? stored : themes[0];
  }, [settled, list, theme, alepha]);

  useEffect(() => {
    if (!settled) return;
    document.documentElement.classList.toggle("dark", resolved === "dark");
  }, [settled, resolved]);

  /**
   * The UNRESOLVED preference, for the things `.dark` cannot express.
   *
   * `.dark` says what the page looks like; it cannot say why. "System, which
   * resolved to dark" and "dark, chosen deliberately" produce the same class,
   * so a three-state control cannot draw itself from it.
   *
   * On `<html>`, outside React's tree, which is the whole point: a component
   * that renders the same markup and lets CSS choose between the copies cannot
   * disagree with prerendered HTML at hydration. See `ButtonDark`.
   */
  useEffect(() => {
    if (!settled) return;
    document.documentElement.setAttribute("data-color-mode", mode);
  }, [settled, mode]);

  useEffect(() => {
    if (!settled) return;
    const root = document.documentElement;
    root.classList.toggle("cvd", vision === "cvd");
    root.setAttribute("data-vision", vision);
  }, [settled, vision]);

  // The boot script paints all of this on the first frame (`UiPersistence`):
  // the rule for picking the theme is the same in both.
  useEffect(() => {
    if (!settled) return;
    UiThemePainter.paintClass(theme, active);
    UiThemePainter.paintMarks(active);
    UiThemePainter.paintFonts(active);
  }, [settled, theme, active]);

  useEffect(() => {
    if (!settled) return;
    UiThemePainter.paintTokens(active, resolved, vision);
  }, [settled, active, resolved, vision]);

  return null;
};
