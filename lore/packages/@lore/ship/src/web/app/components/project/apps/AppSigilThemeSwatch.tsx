import {
  SIGIL_FEEDBACK_THEME_COLORS,
  type SigilFeedbackTheme,
} from "@alepha/lore/sigil";

export interface AppSigilThemeSwatchProps {
  theme: SigilFeedbackTheme;
}

/**
 * A round swatch of a feedback button theme's fill, ringed in the menu's
 * border colour so the white of Light still reads on a white menu.
 */
const AppSigilThemeSwatch = (props: AppSigilThemeSwatchProps) => (
  <span
    aria-hidden="true"
    data-testid="sigil-theme-swatch"
    data-theme={props.theme}
    className="border-border inline-block size-3.5 shrink-0 rounded-full border"
    style={{
      backgroundColor: SIGIL_FEEDBACK_THEME_COLORS[props.theme].bg,
    }}
  />
);

export default AppSigilThemeSwatch;
