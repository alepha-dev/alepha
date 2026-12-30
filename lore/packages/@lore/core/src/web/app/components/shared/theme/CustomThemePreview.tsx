import { useI18n } from "alepha/react/i18n";
import { type CSSProperties, useEffect } from "react";

import {
  type CustomThemeSettings,
  CustomThemes,
  type ThemeMode,
} from "../../../../../schemas/CustomThemes.ts";
import { ThemeFontLoader } from "./ThemeFontLoader.ts";

export interface CustomThemePreviewProps {
  settings: CustomThemeSettings;
  mode: ThemeMode;
}

/**
 * A small Lore page in the theme being made.
 *
 * Its own markup, and none of the kit's components: Tailwind's `dark:` follows
 * the page, so inside a dark page a `Button` or a `Card` cannot show its light
 * side. Every token it reads is set on its box (`CustomThemes.previewTokens`),
 * since one left out would be the page's.
 */
const CustomThemePreview = (props: CustomThemePreviewProps) => {
  const { tr } = useI18n();
  const { settings, mode } = props;
  const stylesheets = CustomThemes.previewStylesheets(settings);

  useEffect(() => {
    ThemeFontLoader.load(stylesheets);
  }, [stylesheets.join(" ")]);

  const card = (id: string, title: string, tag: string, late: boolean) => (
    <div style={CustomThemePreview.CARD}>
      <div style={{ fontWeight: 500 }}>{title}</div>
      <div style={CustomThemePreview.META}>
        <span>{id}</span>
        <span
          style={
            late
              ? { color: "var(--danger-text)", fontWeight: 500 }
              : CustomThemePreview.TAG
          }
        >
          {tag}
        </span>
      </div>
    </div>
  );

  return (
    <div
      role="img"
      aria-label={tr("theme.dialog.preview")}
      data-testid="custom-theme-preview"
      data-mode={mode}
      className="flex min-h-64 overflow-hidden text-xs leading-normal select-none"
      style={
        {
          ...CustomThemes.previewTokens(settings, mode),
          colorScheme: mode,
          color: "var(--foreground)",
          backgroundColor: "var(--background)",
          border: "1px solid var(--border)",
          borderRadius: "calc(var(--radius) * 1.4)",
          fontFamily: "var(--font-sans)",
        } as CSSProperties
      }
    >
      <div
        className="flex w-24 shrink-0 flex-col gap-1 p-2"
        style={{
          color: "var(--sidebar-foreground)",
          backgroundColor: "var(--sidebar)",
          borderInlineEnd: "1px solid var(--sidebar-border)",
          backgroundImage: settings.glow
            ? "radial-gradient(circle at 50% 110%, color-mix(in oklab, var(--primary) 30%, transparent), transparent 60%)"
            : undefined,
        }}
      >
        <span className="px-1.5 py-1 font-semibold">Lore</span>
        <span
          className="px-1.5 py-1"
          style={{
            backgroundColor:
              "color-mix(in oklab, var(--primary) 14%, transparent)",
            borderRadius: "calc(var(--radius) * 0.8)",
          }}
        >
          {tr("theme.preview.quests")}
        </span>
        <span className="px-1.5 py-1">{tr("theme.preview.folios")}</span>
        <span className="px-1.5 py-1">{tr("theme.preview.releases")}</span>
      </div>
      <div
        className="flex min-w-0 flex-1 flex-col gap-2.5 p-3"
        style={
          settings.texture
            ? {
                backgroundImage:
                  "radial-gradient(color-mix(in oklab, var(--foreground) 12%, transparent) 1px, transparent 1px)",
                backgroundSize: "12px 12px",
              }
            : undefined
        }
      >
        <div className="text-lg leading-tight" style={CustomThemePreview.TITLE}>
          {tr("theme.preview.heading")}
        </div>
        {card(
          "#Q12",
          tr("theme.preview.quest1"),
          tr("theme.preview.tag"),
          false,
        )}
        {card(
          "#Q15",
          tr("theme.preview.quest2"),
          tr("theme.preview.late"),
          true,
        )}
        <div className="flex flex-wrap gap-1.5">
          <span
            className="px-2.5 py-1 font-medium"
            data-part="primary"
            style={{
              ...CustomThemePreview.BUTTON,
              color: "var(--primary-foreground)",
              backgroundColor: "var(--primary)",
              borderColor: "color-mix(in oklch, var(--primary), black 25%)",
              ...(settings.sheen && CustomThemePreview.SHEEN),
            }}
          >
            {tr("theme.preview.primary")}
          </span>
          <span
            className="px-2.5 py-1 font-medium"
            style={{
              ...CustomThemePreview.BUTTON,
              backgroundColor: "var(--secondary)",
              borderColor: "var(--border)",
            }}
          >
            {tr("theme.preview.secondary")}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span
            data-part="link"
            style={{ color: "var(--primary)", textDecoration: "underline" }}
          >
            {tr("theme.preview.link")}
          </span>
          <code
            className="px-1.5 py-0.5"
            style={{
              fontFamily: "var(--font-mono)",
              backgroundColor: "var(--muted)",
              borderRadius: "calc(var(--radius) * 0.6)",
            }}
          >
            lore quest list
          </code>
        </div>
      </div>
    </div>
  );
};

/**
 * The shadow's colour is a tint the member does not choose, near black in
 * every built-in theme: only its strength is shown.
 */
CustomThemePreview.CARD = {
  padding: "0.5rem 0.625rem",
  color: "var(--card-foreground)",
  backgroundColor: "var(--card)",
  border: "1px solid var(--border)",
  borderRadius: "calc(var(--radius) * 1.4)",
  boxShadow:
    "0 1px 2px rgb(0 0 0 / var(--shadow-alpha)), 0 2px 6px rgb(0 0 0 / var(--shadow-alpha))",
} as CSSProperties;

CustomThemePreview.META = {
  display: "flex",
  justifyContent: "space-between",
  marginTop: "0.25rem",
  color: "var(--muted-foreground)",
} as CSSProperties;

CustomThemePreview.TAG = {
  padding: "0 0.375rem",
  color: "var(--secondary-foreground)",
  backgroundColor: "var(--secondary)",
  borderRadius: "calc(var(--radius) * 0.6)",
} as CSSProperties;

CustomThemePreview.TITLE = {
  fontFamily: "var(--font-heading)",
  fontWeight: "var(--heading-weight, 600)",
  letterSpacing: "var(--heading-tracking, normal)",
  textTransform: "var(--heading-transform, none)",
} as CSSProperties;

/**
 * The light the kit's solid button carries (`@alepha/ui`, `Button.tsx`).
 */
CustomThemePreview.SHEEN = {
  backgroundImage:
    "linear-gradient(to bottom, rgb(255 255 255 / 0.15), transparent)",
  boxShadow:
    "inset 0 1px 0 rgb(255 255 255 / 0.2), 0 1px 2px rgb(0 0 0 / 0.15)",
} as CSSProperties;

CustomThemePreview.BUTTON = {
  border: "1px solid",
  borderRadius: "var(--radius)",
} as CSSProperties;

export default CustomThemePreview;
