import { type Infer, z } from "alepha";

import { uiThemeSchema } from "./uiThemeSchema.ts";

/**
 * What a browser keeps of the active custom theme: the theme, and the id of
 * the user it belongs to.
 */
export const uiStoredThemeSchema = z.object({
  userId: z.string(),
  theme: uiThemeSchema.required({ base: true }),
});

export type UiStoredTheme = Infer<typeof uiStoredThemeSchema>;
