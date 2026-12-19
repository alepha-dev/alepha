import {
  SIGIL_FEEDBACK_THEME_COLORS,
  SIGIL_FEEDBACK_THEME_DEFAULT,
  SIGIL_FEEDBACK_THEMES,
  type SigilFeedbackThemeColors,
} from "../../shared/sigilFeedbackTheme.ts";

/**
 * A theme's colours as the custom properties every rule below reads.
 */
const themeVariables = (colors: SigilFeedbackThemeColors): string =>
  [
    `  --fb-bg: ${colors.bg};`,
    `  --fb-hover: ${colors.hover};`,
    `  --fb-fg: ${colors.fg};`,
    `  --fb-ring: ${colors.ring};`,
    `  --fb-edge: ${colors.edge};`,
  ].join("\n");

/**
 * The feedback button's whole stylesheet, rendered by the button itself in a
 * `<style>` element.
 *
 * ## Why a stylesheet at all
 *
 * The button used to be styled inline, which needs nothing from the host and
 * cannot express `:hover`, `:focus-visible` or a media query. A control with no
 * hover and no visible focus is what made it read as a sticker on the page
 * rather than as a button. This keeps the property that mattered, no stylesheet
 * for the host app to import, and gets the states.
 *
 * ## Why it is a constant
 *
 * Nothing from the app's config is ever interpolated into it: the theme
 * colours come from the constant {@link SIGIL_FEEDBACK_THEME_COLORS}, which the
 * settings page's swatches read too. The shape, the
 * theme and the side arrive as `data-*` attributes holding values already
 * narrowed to a known list, and every rule below is selected by them. A config
 * value therefore cannot write CSS on a third-party page, whatever it holds.
 *
 * ## Selectors
 *
 * Everything hangs off `.alepha-sigil-fb` / `.alepha-sigil-fb-thanks` with an
 * element and an attribute in the selector, which outranks a host's element
 * resets (`button { ... }`) without resorting to `!important`.
 */
export const SIGIL_FEEDBACK_BUTTON_CSS = `
button.alepha-sigil-fb[data-shape] {
${themeVariables(SIGIL_FEEDBACK_THEME_COLORS[SIGIL_FEEDBACK_THEME_DEFAULT])}
  position: fixed;
  z-index: 2147483000;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  box-sizing: border-box;
  margin: 0;
  border: 0;
  cursor: pointer;
  background: var(--fb-bg);
  color: var(--fb-fg);
  font: 500 13px/1 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  letter-spacing: 0.01em;
  text-transform: none;
  white-space: nowrap;
  touch-action: none;
  user-select: none;
  -webkit-user-select: none;
  -webkit-touch-callout: none;
  -webkit-tap-highlight-color: transparent;
  box-shadow:
    inset 0 0 0 1px var(--fb-edge),
    0 1px 2px rgba(0, 0, 0, 0.1),
    0 6px 16px -4px rgba(0, 0, 0, 0.22);
  transition:
    background-color 0.15s ease,
    transform 0.15s ease,
    box-shadow 0.15s ease;
}
button.alepha-sigil-fb[data-shape]:hover {
  background: var(--fb-hover);
  transform: translateY(-1px);
  box-shadow:
    inset 0 0 0 1px var(--fb-edge),
    0 2px 4px rgba(0, 0, 0, 0.1),
    0 10px 22px -6px rgba(0, 0, 0, 0.28);
}
button.alepha-sigil-fb[data-shape]:active {
  transform: scale(0.97);
}
button.alepha-sigil-fb[data-shape]:focus-visible {
  outline: 2px solid var(--fb-ring);
  outline-offset: 2px;
}
button.alepha-sigil-fb[data-shape] svg {
  flex: none;
  width: 16px;
  height: 16px;
}

${SIGIL_FEEDBACK_THEMES.map(
  (theme) => `button.alepha-sigil-fb[data-theme="${theme}"] {
${themeVariables(SIGIL_FEEDBACK_THEME_COLORS[theme])}
}`,
).join("\n")}

button.alepha-sigil-fb[data-shape="circle"],
button.alepha-sigil-fb[data-shape="pill"] {
  bottom: calc(16px + env(safe-area-inset-bottom, 0px));
}
button.alepha-sigil-fb[data-shape="circle"] {
  width: 38px;
  height: 38px;
  padding: 0;
  border-radius: 9999px;
}
button.alepha-sigil-fb[data-shape="circle"] svg {
  width: 18px;
  height: 18px;
}
button.alepha-sigil-fb[data-shape="pill"] {
  height: 34px;
  padding: 0 13px 0 11px;
  border-radius: 9px;
}
button.alepha-sigil-fb[data-shape="tab"] {
  top: 50%;
  padding: 12px 7px;
  font-size: 12px;
  writing-mode: vertical-rl;
  transform: translateY(-50%);
}
button.alepha-sigil-fb[data-shape="tab"]:hover,
button.alepha-sigil-fb[data-shape="tab"]:active {
  transform: translateY(-50%);
}

button.alepha-sigil-fb[data-side="right"] {
  right: calc(16px + env(safe-area-inset-right, 0px));
}
button.alepha-sigil-fb[data-side="left"] {
  left: calc(16px + env(safe-area-inset-left, 0px));
}
button.alepha-sigil-fb[data-shape="tab"][data-side="right"] {
  right: 0;
  border-radius: 8px 0 0 8px;
}
button.alepha-sigil-fb[data-shape="tab"][data-side="left"] {
  left: 0;
  border-radius: 8px 0 0 8px;
  transform: translateY(-50%) rotate(180deg);
}

button.alepha-sigil-fb[data-shape][data-positioned="true"] {
  right: auto;
  bottom: auto;
}
button.alepha-sigil-fb[data-shape="tab"][data-positioned="true"],
button.alepha-sigil-fb[data-shape="tab"][data-positioned="true"]:hover,
button.alepha-sigil-fb[data-shape="tab"][data-positioned="true"]:active {
  transform: none;
  border-radius: 8px;
}
button.alepha-sigil-fb[data-shape="tab"][data-side="left"][data-positioned="true"],
button.alepha-sigil-fb[data-shape="tab"][data-side="left"][data-positioned="true"]:hover,
button.alepha-sigil-fb[data-shape="tab"][data-side="left"][data-positioned="true"]:active {
  transform: rotate(180deg);
  border-radius: 8px;
}

button.alepha-sigil-fb[data-shape][data-dragging="true"],
button.alepha-sigil-fb[data-shape][data-dragging="true"]:hover,
button.alepha-sigil-fb[data-shape][data-dragging="true"]:active {
  cursor: grabbing;
  touch-action: none;
  transition: none;
  transform: scale(1.06);
  box-shadow:
    inset 0 0 0 1px var(--fb-edge),
    0 0 0 3px var(--fb-ring),
    0 12px 28px -4px rgba(0, 0, 0, 0.35);
}
button.alepha-sigil-fb[data-shape="tab"][data-side="left"][data-dragging="true"],
button.alepha-sigil-fb[data-shape="tab"][data-side="left"][data-dragging="true"]:hover,
button.alepha-sigil-fb[data-shape="tab"][data-side="left"][data-dragging="true"]:active {
  transform: rotate(180deg) scale(1.06);
}

div.alepha-sigil-fb-thanks[data-shape] {
  position: fixed;
  z-index: 2147483000;
  bottom: calc(62px + env(safe-area-inset-bottom, 0px));
  display: inline-flex;
  align-items: center;
  gap: 6px;
  box-sizing: border-box;
  padding: 8px 12px;
  border-radius: 9px;
  background: #18181b;
  color: #ffffff;
  font: 500 13px/1 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  box-shadow:
    inset 0 0 0 1px rgba(255, 255, 255, 0.12),
    0 6px 16px -4px rgba(0, 0, 0, 0.3);
  pointer-events: none;
}
div.alepha-sigil-fb-thanks[data-shape="tab"] {
  bottom: calc(16px + env(safe-area-inset-bottom, 0px));
}
div.alepha-sigil-fb-thanks[data-side="right"] {
  right: calc(16px + env(safe-area-inset-right, 0px));
}
div.alepha-sigil-fb-thanks[data-side="left"] {
  left: calc(16px + env(safe-area-inset-left, 0px));
}

@media (max-width: 480px) {
  button.alepha-sigil-fb[data-shape="pill"] {
    width: 38px;
    height: 38px;
    padding: 0;
    border-radius: 9999px;
  }
  button.alepha-sigil-fb[data-shape="pill"] .alepha-sigil-fb-label {
    display: none;
  }
}
@media (prefers-reduced-motion: reduce) {
  button.alepha-sigil-fb[data-shape] {
    transition: none;
  }
}
`;
