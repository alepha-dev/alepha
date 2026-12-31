import { $hook, $inject, Alepha } from "alepha";
import { type UiTheme, uiThemeListAtom } from "alepha/react/ui";

export class ThemesProvider {
  alepha = $inject(Alepha);

  /**
   * The themes Lore offers, on the class so a test or a subclass can replace
   * the list.
   *
   * A swatch is the theme's own tokens, read from `apps/lore/src/main.css`
   * and never picked by eye: for Forest, Lavandula and Winter, the light
   * primary, the dark primary, the light page and the dark card. A token
   * that moves takes its swatch with it, and its value in `ThemeBases`, where
   * a custom theme starts from.
   */
  protected readonly themes: UiTheme[] = [
    {
      id: "default",
      label: "Neutral",
      swatch: ["#0a0a0a", "#f4f4f5", "#f8f8f8", "#71717a"],
      fontHref: "/fonts/default.css",
      // The one theme with the slim tab bar: every other draws folder tabs.
      tabs: "pill",
    },
    {
      id: "forest",
      label: "Forest",
      swatch: ["#146720", "#53a640", "#ebf3e7", "#0c2310"],
      fontHref: "/fonts/forest.css",
    },
    {
      id: "lavandula",
      label: "Lavandula",
      swatch: ["#683ecf", "#9b76ff", "#f1eefd", "#181330"],
      fontHref: "/fonts/lavandula.css",
    },
    {
      id: "winter",
      label: "Winter",
      swatch: ["#006aa8", "#00aee9", "#eef7fc", "#0b1f2e"],
      fontHref: "/fonts/winter.css",
    },
    {
      id: "tangor",
      label: "Tangor",
      swatch: ["#d97757", "#efefef", "#ffffff", "#191919"],
      fontHref: "/fonts/tangor.css",
      // Flat surfaces, like the desktop app its palette comes from (#Q6583).
      texture: false,
      glow: false,
      sheen: false,
    },
    {
      id: "mona",
      label: "Mona",
      swatch: ["#0969da", "#1f883d", "#f6f8fa", "#0d1117"],
      fontHref: "/fonts/mona.css",
    },
  ];

  register = $hook({
    on: "start",
    handler: async () => {
      this.alepha.store.set(uiThemeListAtom, this.themes);
    },
  });
}
