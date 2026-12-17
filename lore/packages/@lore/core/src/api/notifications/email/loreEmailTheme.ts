/**
 * Visual tokens and class-based dark-mode stylesheet shared by every Lore email
 * template (#Q5403).
 *
 * Inline styles carry the light-mode zinc palette and always outrank a media
 * query, so every themed element also carries a `lore-*` class whose dark-mode
 * override uses `!important` inside the single `<style>` block emitted by
 * `LoreEmailLayout`.
 */

export type LoreEmailTone = "error" | "warning" | "success" | "neutral";

export const LORE_EMAIL_FONTS = {
  sans: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
  mono: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
} as const;

export const LORE_EMAIL_COLORS = {
  light: {
    canvas: "#f4f4f5",
    card: "#ffffff",
    surface: "#fafafa",
    border: "#e4e4e7",
    text: "#09090b",
    prose: "#3f3f46",
    muted: "#71717a",
    ctaBg: "#18181b",
    ctaText: "#ffffff",
    link: "#18181b",
    codeBg: "#f4f4f5",
    codeBorder: "#e4e4e7",
    codeText: "#18181b",
    tones: {
      error: {
        bg: "#fef2f2",
        text: "#b91c1c",
        border: "#fecaca",
        accent: "#dc2626",
        calloutText: "#991b1b",
      },
      warning: {
        bg: "#fffbeb",
        text: "#b45309",
        border: "#fde68a",
        accent: "#d97706",
        calloutText: "#92400e",
      },
      success: {
        bg: "#ecfdf5",
        text: "#047857",
        border: "#a7f3d0",
        accent: "#059669",
        calloutText: "#065f46",
      },
      neutral: {
        bg: "#f4f4f5",
        text: "#3f3f46",
        border: "#e4e4e7",
        accent: "#71717a",
        calloutText: "#3f3f46",
      },
    },
  },
  dark: {
    canvas: "#09090b",
    card: "#111113",
    surface: "#18181b",
    border: "#27272a",
    text: "#fafafa",
    prose: "#d4d4d8",
    muted: "#a1a1aa",
    ctaBg: "#fafafa",
    ctaText: "#09090b",
    link: "#fafafa",
    codeBg: "#18181b",
    codeBorder: "#27272a",
    codeText: "#f4f4f5",
    tones: {
      error: {
        bg: "#2a1215",
        text: "#fca5a5",
        border: "#7f1d1d",
        accent: "#ef4444",
        calloutText: "#fecaca",
      },
      warning: {
        bg: "#271c0a",
        text: "#fcd34d",
        border: "#78350f",
        accent: "#f59e0b",
        calloutText: "#fde68a",
      },
      success: {
        bg: "#0a241b",
        text: "#6ee7b7",
        border: "#065f46",
        accent: "#10b981",
        calloutText: "#a7f3d0",
      },
      neutral: {
        bg: "#18181b",
        text: "#d4d4d8",
        border: "#27272a",
        accent: "#a1a1aa",
        calloutText: "#d4d4d8",
      },
    },
  },
} as const;

export const LORE_EMAIL_STYLESHEET = `
:root {
  color-scheme: light dark;
  supported-color-schemes: light dark;
}
.lore-logo-dark {
  display: none !important;
  max-height: 0 !important;
  overflow: hidden !important;
  mso-hide: all;
}
.lore-fragment {
  font-family: ${LORE_EMAIL_FONTS.sans};
  font-size: 14px;
  line-height: 22px;
  color: ${LORE_EMAIL_COLORS.light.prose};
}
.lore-fragment h1 {
  margin: 0 0 12px;
  font-size: 20px;
  font-weight: 600;
  line-height: 28px;
  letter-spacing: -0.015em;
  color: ${LORE_EMAIL_COLORS.light.text};
}
.lore-fragment p {
  margin: 0 0 14px;
  font-size: 14px;
  line-height: 22px;
  color: ${LORE_EMAIL_COLORS.light.prose};
}
.lore-fragment p:last-child {
  margin-bottom: 0;
}
.lore-fragment a {
  color: ${LORE_EMAIL_COLORS.light.link};
  text-decoration: underline;
  text-underline-offset: 2px;
}
.lore-fragment strong {
  color: ${LORE_EMAIL_COLORS.light.text};
  font-weight: 600;
}
.lore-fragment code {
  font-family: ${LORE_EMAIL_FONTS.mono};
  font-size: 13px;
  background-color: ${LORE_EMAIL_COLORS.light.codeBg};
  border: 1px solid ${LORE_EMAIL_COLORS.light.codeBorder};
  color: ${LORE_EMAIL_COLORS.light.codeText};
  padding: 1px 5px;
  border-radius: 4px;
}
.lore-fragment .alepha-email-code {
  background-color: ${LORE_EMAIL_COLORS.light.codeBg} !important;
  color: ${LORE_EMAIL_COLORS.light.codeText} !important;
  border: 1px solid ${LORE_EMAIL_COLORS.light.codeBorder};
  font-family: ${LORE_EMAIL_FONTS.mono} !important;
}
.lore-fragment .alepha-email-cta {
  background-color: ${LORE_EMAIL_COLORS.light.ctaBg} !important;
  color: ${LORE_EMAIL_COLORS.light.ctaText} !important;
  text-decoration: none !important;
  border-radius: 8px !important;
  font-weight: 500;
}
.lore-fragment .alepha-email-muted {
  color: ${LORE_EMAIL_COLORS.light.muted} !important;
  font-size: 12px;
  line-height: 18px;
}
@media (prefers-color-scheme: dark) {
  body,
  .lore-canvas,
  .lore-canvas > table,
  .lore-canvas > table > tbody > tr > td {
    background-color: ${LORE_EMAIL_COLORS.dark.canvas} !important;
    color: ${LORE_EMAIL_COLORS.dark.text} !important;
  }
  .lore-card {
    background-color: ${LORE_EMAIL_COLORS.dark.card} !important;
    border-color: ${LORE_EMAIL_COLORS.dark.border} !important;
  }
  .lore-text {
    color: ${LORE_EMAIL_COLORS.dark.text} !important;
  }
  .lore-prose {
    color: ${LORE_EMAIL_COLORS.dark.prose} !important;
  }
  .lore-muted {
    color: ${LORE_EMAIL_COLORS.dark.muted} !important;
  }
  .lore-border {
    border-color: ${LORE_EMAIL_COLORS.dark.border} !important;
  }
  .lore-hr {
    border-top-color: ${LORE_EMAIL_COLORS.dark.border} !important;
  }
  .lore-cta {
    background-color: ${LORE_EMAIL_COLORS.dark.ctaBg} !important;
    color: ${LORE_EMAIL_COLORS.dark.ctaText} !important;
  }
  .lore-link {
    color: ${LORE_EMAIL_COLORS.dark.link} !important;
  }
  .lore-footer-link {
    color: ${LORE_EMAIL_COLORS.dark.muted} !important;
  }
  .lore-logo-light {
    display: none !important;
    max-height: 0 !important;
    overflow: hidden !important;
  }
  .lore-logo-dark {
    display: inline-block !important;
    max-height: none !important;
    overflow: visible !important;
  }
  .lore-badge-error {
    background-color: ${LORE_EMAIL_COLORS.dark.tones.error.bg} !important;
    color: ${LORE_EMAIL_COLORS.dark.tones.error.text} !important;
    border-color: ${LORE_EMAIL_COLORS.dark.tones.error.border} !important;
  }
  .lore-badge-warning {
    background-color: ${LORE_EMAIL_COLORS.dark.tones.warning.bg} !important;
    color: ${LORE_EMAIL_COLORS.dark.tones.warning.text} !important;
    border-color: ${LORE_EMAIL_COLORS.dark.tones.warning.border} !important;
  }
  .lore-badge-success {
    background-color: ${LORE_EMAIL_COLORS.dark.tones.success.bg} !important;
    color: ${LORE_EMAIL_COLORS.dark.tones.success.text} !important;
    border-color: ${LORE_EMAIL_COLORS.dark.tones.success.border} !important;
  }
  .lore-badge-neutral {
    background-color: ${LORE_EMAIL_COLORS.dark.tones.neutral.bg} !important;
    color: ${LORE_EMAIL_COLORS.dark.tones.neutral.text} !important;
    border-color: ${LORE_EMAIL_COLORS.dark.tones.neutral.border} !important;
  }
  .lore-callout-neutral {
    background-color: ${LORE_EMAIL_COLORS.dark.surface} !important;
    border-color: ${LORE_EMAIL_COLORS.dark.border} !important;
    color: ${LORE_EMAIL_COLORS.dark.tones.neutral.calloutText} !important;
  }
  .lore-callout-error {
    background-color: ${LORE_EMAIL_COLORS.dark.tones.error.bg} !important;
    border-color: ${LORE_EMAIL_COLORS.dark.tones.error.border} !important;
    border-left-color: ${LORE_EMAIL_COLORS.dark.tones.error.accent} !important;
    color: ${LORE_EMAIL_COLORS.dark.tones.error.calloutText} !important;
  }
  .lore-callout-warning {
    background-color: ${LORE_EMAIL_COLORS.dark.tones.warning.bg} !important;
    border-color: ${LORE_EMAIL_COLORS.dark.tones.warning.border} !important;
    border-left-color: ${LORE_EMAIL_COLORS.dark.tones.warning.accent} !important;
    color: ${LORE_EMAIL_COLORS.dark.tones.warning.calloutText} !important;
  }
  .lore-callout-success {
    background-color: ${LORE_EMAIL_COLORS.dark.tones.success.bg} !important;
    border-color: ${LORE_EMAIL_COLORS.dark.tones.success.border} !important;
    border-left-color: ${LORE_EMAIL_COLORS.dark.tones.success.accent} !important;
    color: ${LORE_EMAIL_COLORS.dark.tones.success.calloutText} !important;
  }
  .lore-panel {
    background-color: ${LORE_EMAIL_COLORS.dark.surface} !important;
    border-color: ${LORE_EMAIL_COLORS.dark.border} !important;
    color: ${LORE_EMAIL_COLORS.dark.prose} !important;
  }
  .lore-md-pre {
    background-color: ${LORE_EMAIL_COLORS.dark.canvas} !important;
    border-color: ${LORE_EMAIL_COLORS.dark.border} !important;
    color: ${LORE_EMAIL_COLORS.dark.codeText} !important;
  }
  .lore-md-code {
    background-color: ${LORE_EMAIL_COLORS.dark.border} !important;
    color: ${LORE_EMAIL_COLORS.dark.codeText} !important;
  }
  .lore-md-a {
    color: ${LORE_EMAIL_COLORS.dark.link} !important;
  }
  .lore-fragment,
  .lore-fragment p {
    color: ${LORE_EMAIL_COLORS.dark.prose} !important;
  }
  .lore-fragment h1,
  .lore-fragment strong {
    color: ${LORE_EMAIL_COLORS.dark.text} !important;
  }
  .lore-fragment a {
    color: ${LORE_EMAIL_COLORS.dark.link} !important;
  }
  .lore-fragment code {
    background-color: ${LORE_EMAIL_COLORS.dark.codeBg} !important;
    border-color: ${LORE_EMAIL_COLORS.dark.codeBorder} !important;
    color: ${LORE_EMAIL_COLORS.dark.codeText} !important;
  }
  .lore-fragment .alepha-email-code {
    background-color: ${LORE_EMAIL_COLORS.dark.codeBg} !important;
    border-color: ${LORE_EMAIL_COLORS.dark.codeBorder} !important;
    color: ${LORE_EMAIL_COLORS.dark.codeText} !important;
  }
  .lore-fragment .alepha-email-cta {
    background-color: ${LORE_EMAIL_COLORS.dark.ctaBg} !important;
    color: ${LORE_EMAIL_COLORS.dark.ctaText} !important;
  }
  .lore-fragment .alepha-email-muted {
    color: ${LORE_EMAIL_COLORS.dark.muted} !important;
  }
}
@media only screen and (max-width: 600px) {
  .lore-outer {
    padding: 20px 12px !important;
  }
  .lore-card {
    padding: 22px 20px !important;
    border-radius: 10px !important;
  }
}
`.trim();
