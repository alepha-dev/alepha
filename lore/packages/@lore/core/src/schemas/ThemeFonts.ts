/**
 * What a font family may be used for: text, headings or code.
 */
export type ThemeFontRole = "text" | "heading" | "code";

export type ThemeFontId =
  | "inter"
  | "geist"
  | "host-grotesk"
  | "ibm-plex-sans"
  | "mona-sans"
  | "spectral"
  | "cinzel"
  | "jetbrains-mono"
  | "ibm-plex-mono";

/**
 * One font family Lore hosts.
 */
export interface ThemeFont {
  id: ThemeFontId;
  /**
   * The family's name, which is a name in every language.
   */
  label: string;
  roles: readonly ThemeFontRole[];
  /**
   * The value of `--font-sans`, `--font-heading` or `--font-mono`.
   */
  stack: string;
  /**
   * The stylesheet carrying this family alone, written by `yarn fonts`.
   */
  href: string;
  /**
   * The family and weights asked of Google Fonts, for `yarn fonts`.
   */
  google: string;
  /**
   * What the family takes as a heading: `--heading-weight` and
   * `--heading-tracking`. Absent from a family no heading is set in.
   *
   * The values of the theme whose headings it draws. `initial` empties the
   * token, so a heading keeps the weight and tracking of its own component:
   * the default theme's choice for Inter, and the one for a family no theme
   * sets its headings in.
   */
  heading?: { weight: string; tracking: string };
}

/**
 * Every font family Lore hosts, once: what a custom theme picks from, and
 * what `yarn fonts` (`apps/lore/scripts/fetch-fonts.ts`) writes one stylesheet
 * each for.
 *
 * ⚠️ That script runs on plain Node, outside any container: nothing is
 * imported here.
 */
export class ThemeFonts {
  protected static readonly SANS =
    'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

  public static readonly ALL: readonly ThemeFont[] = [
    {
      id: "inter",
      label: "Inter",
      roles: ["text", "heading"],
      stack: `"Inter", ${ThemeFonts.SANS}`,
      href: "/fonts/family-inter.css",
      google: "Inter:wght@400;500;600;700",
      heading: { weight: "initial", tracking: "initial" },
    },
    {
      id: "geist",
      label: "Geist",
      roles: ["text", "heading"],
      stack: `"Geist", ${ThemeFonts.SANS}`,
      href: "/fonts/family-geist.css",
      google: "Geist:wght@400;500;600;700",
      heading: { weight: "initial", tracking: "initial" },
    },
    {
      id: "host-grotesk",
      label: "Host Grotesk",
      roles: ["text", "heading"],
      stack: '"Host Grotesk", ui-sans-serif, system-ui, sans-serif',
      href: "/fonts/family-host-grotesk.css",
      // A range and not four weights: its headings are set at 520.
      google: "Host+Grotesk:wght@400..700",
      heading: { weight: "520", tracking: "0" },
    },
    {
      id: "ibm-plex-sans",
      label: "IBM Plex Sans",
      roles: ["text", "heading"],
      stack: '"IBM Plex Sans", ui-sans-serif, system-ui, sans-serif',
      href: "/fonts/family-ibm-plex-sans.css",
      google: "IBM+Plex+Sans:wght@400;500;600;700",
      heading: { weight: "initial", tracking: "initial" },
    },
    {
      id: "mona-sans",
      label: "Mona Sans",
      roles: ["text", "heading"],
      stack:
        '"Mona Sans", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif',
      href: "/fonts/family-mona-sans.css",
      google: "Mona+Sans:wght@400;500;600;700",
      heading: { weight: "600", tracking: "-0.01em" },
    },
    {
      id: "spectral",
      label: "Spectral",
      roles: ["text", "heading"],
      stack:
        '"Spectral", "Iowan Old Style", "Palatino Linotype", Georgia, serif',
      href: "/fonts/family-spectral.css",
      google: "Spectral:ital,wght@0,400;0,500;0,600;0,700;1,400",
      heading: { weight: "600", tracking: "0" },
    },
    {
      id: "cinzel",
      label: "Cinzel",
      roles: ["heading"],
      stack: '"Cinzel", "Trajan Pro", "Times New Roman", serif',
      href: "/fonts/family-cinzel.css",
      google: "Cinzel:wght@500;700",
      // Lavandula's. Winter sets it lighter and tighter, for itself.
      heading: { weight: "700", tracking: "0.08em" },
    },
    {
      id: "jetbrains-mono",
      label: "JetBrains Mono",
      roles: ["code"],
      stack:
        '"JetBrains Mono", "JetBrains Mono Variable", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
      href: "/fonts/family-jetbrains-mono.css",
      google: "JetBrains+Mono:wght@400;500",
    },
    {
      id: "ibm-plex-mono",
      label: "IBM Plex Mono",
      roles: ["code"],
      stack: '"IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, monospace',
      href: "/fonts/family-ibm-plex-mono.css",
      google: "IBM+Plex+Mono:wght@400;500",
    },
  ];

  /**
   * The families a role may take, in the list's order.
   */
  public static forRole(role: ThemeFontRole): readonly ThemeFont[] {
    return ThemeFonts.ALL.filter((it) => it.roles.includes(role));
  }

  public static get(id: string): ThemeFont | undefined {
    return ThemeFonts.ALL.find((it) => it.id === id);
  }
}
