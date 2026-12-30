import { type Infer, z } from "alepha";

import {
  THEME_NAME_MAX_LENGTH,
  THEME_SHADOW_MAX,
} from "./customThemeSchema.ts";
import { ThemeBases } from "./ThemeBases.ts";
import { themeColorsSchema } from "./themeColorsSchema.ts";
import { ThemeFonts } from "./ThemeFonts.ts";

/**
 * What the Custom theme dialog holds: a name and every setting, nothing left
 * out (`CustomThemeSettings`). `CustomThemes.toSaved` turns it into the little
 * that is saved.
 */
export const customThemeFormSchema = z.object({
  name: z.string().trim().min(1).max(THEME_NAME_MAX_LENGTH),
  base: z.enum(ThemeBases.IDS),
  colors: z.object({ light: themeColorsSchema, dark: themeColorsSchema }),
  fonts: z.object({
    text: z.enum(ThemeFonts.forRole("text").map((it) => it.id)),
    heading: z.enum([
      "text",
      ...ThemeFonts.forRole("heading").map((it) => it.id),
    ]),
    code: z.enum(ThemeFonts.forRole("code").map((it) => it.id)),
  }),
  radius: z.integer(),
  shadow: z.integer().min(0).max(THEME_SHADOW_MAX),
  texture: z.boolean(),
  glow: z.boolean(),
  sheen: z.boolean(),
  uppercaseHeadings: z.boolean(),
});

export type CustomThemeForm = Infer<typeof customThemeFormSchema>;
