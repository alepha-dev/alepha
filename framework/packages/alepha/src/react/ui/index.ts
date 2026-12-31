import { $module } from "alepha";

import type { UiState } from "./atoms/uiAtom.ts";
import type { UiThemeList } from "./atoms/uiThemeListAtom.ts";
import { uiThemeListAtom } from "./atoms/uiThemeListAtom.ts";
import { UiPersistence } from "./services/UiPersistence.ts";
import { UiThemeStorage } from "./services/UiThemeStorage.ts";

// ---------------------------------------------------------------------------------------------------------------------

export * from "./atoms/uiAtom.ts";
export * from "./atoms/uiThemeListAtom.ts";
export * from "./components/ColorScheme.tsx";
export * from "./hooks/useActiveTheme.ts";
export * from "./hooks/useColorMode.ts";
export * from "./hooks/useSidebarState.ts";
export * from "./hooks/useTheme.ts";
export * from "./hooks/useUiState.ts";
export * from "./hooks/useVisionMode.ts";
export * from "./helpers/SchemaControl.ts";
export * from "./schemas/uiStoredThemeSchema.ts";
export * from "./schemas/uiThemeSchema.ts";
export * from "./services/UiPersistence.ts";
export * from "./services/UiThemeStorage.ts";

// ---------------------------------------------------------------------------------------------------------------------

declare module "alepha" {
  export interface State {
    "alepha.react.ui": UiState;
    "alepha.react.ui.themes": UiThemeList;
  }
}

// ---------------------------------------------------------------------------------------------------------------------

/**
 * Persisted UI state: color mode, theme palette, vision mode (colour-blind
 * palette), sidebar collapsed state.
 *
 * Backed by an `alepha-ui` cookie so preferences survive reloads. The server
 * renders the same markup for every visitor, and an inline boot script paints
 * the preferences from the cookie before first paint (no flash of wrong
 * theme).
 *
 * @module alepha.react.ui
 */
export const AlephaReactUi = $module({
  name: "alepha.react.ui",
  atoms: [uiThemeListAtom],
  services: [UiPersistence, UiThemeStorage],
});
