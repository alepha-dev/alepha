import { useAlepha, useStore } from "alepha/react";
import { useMemo } from "react";

import { uiThemeListAtom } from "../atoms/uiThemeListAtom.ts";
import type { UiTheme } from "../schemas/uiThemeSchema.ts";
import { UiThemeStorage } from "../services/UiThemeStorage.ts";
import { useTheme } from "./useTheme.ts";

/**
 * The selected theme itself, where {@link useTheme} gives its id: what a
 * component reads to follow a setting of the theme, such as `tabs`.
 *
 * An id the list does not hold is this browser's copy of a custom theme
 * (`UiThemeStorage`), or else the first theme. The server and the hydration
 * pass see the default theme, as `useTheme` does.
 *
 * @example
 * const look = useActiveTheme()?.tabs ?? "folder";
 */
export const useActiveTheme = (): UiTheme | undefined => {
  const alepha = useAlepha();
  const { theme } = useTheme();
  const [list] = useStore(uiThemeListAtom);

  return useMemo(() => {
    const themes = list ?? [];
    const listed = themes.find((it) => it.id === theme);
    if (listed) return listed;
    // Registered with the boot script: without it, there is no copy to keep.
    const stored =
      alepha.isBrowser() && alepha.has(UiThemeStorage)
        ? alepha.inject(UiThemeStorage).read()?.theme
        : undefined;
    return stored?.id === theme ? stored : themes[0];
  }, [list, theme, alepha]);
};
