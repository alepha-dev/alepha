import { $atom, type Infer, z } from "alepha";

import { uiThemeSchema } from "../schemas/uiThemeSchema.ts";

/**
 * Available themes the user can pick from. Apps populate this atom on boot
 * (e.g. `alepha.store.set(uiThemeListAtom, MY_THEMES)`); UI consumers like
 * `<ButtonTheme/>` read it to render a picker. The selected theme id is
 * persisted separately in `uiAtom.theme`.
 *
 * Defaults to a single `"default"` entry so the registry stays usable when
 * an app doesn't declare its own list.
 *
 * ⚠️ A user's own themes (those with a `base`) are added in the browser only,
 * never on the server: a rendered page is shared by the page cache.
 */
export const uiThemeListAtom = $atom({
  name: "alepha.react.ui.themes",
  schema: z.array(uiThemeSchema),
  default: [{ id: "default", label: "Default" }],
});

export type UiThemeList = Infer<typeof uiThemeListAtom.schema>;
