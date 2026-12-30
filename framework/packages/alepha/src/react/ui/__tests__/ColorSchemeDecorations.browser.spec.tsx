import { act, render } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaContext } from "alepha/react";
import type { Head } from "alepha/react/head";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { uiAtom } from "../atoms/uiAtom.ts";
import { uiThemeListAtom } from "../atoms/uiThemeListAtom.ts";
import { ColorScheme } from "../components/ColorScheme.tsx";
import { AlephaReactUi, UiPersistence } from "../index.ts";
import type { UiTheme } from "../schemas/uiThemeSchema.ts";

/**
 * A theme turns its texture, its glow or its sheen off, and `<html>` says so: from the
 * boot script on the first paint, then from `<ColorScheme/>`. Both read the
 * same list and must agree, or the decoration flashes at hydration.
 */
describe("theme decorations", () => {
  const THEMES: UiTheme[] = [
    { id: "default", label: "Default" },
    { id: "flat", label: "Flat", texture: false, glow: false, sheen: false },
    { id: "still", label: "Still", glow: false },
    { id: "matte", label: "Matte", sheen: false },
    { id: "loud", label: "Loud", texture: true, glow: true, sheen: true },
  ];

  const root = document.documentElement;

  const marks = () => ({
    texture: root.getAttribute("data-theme-texture"),
    glow: root.getAttribute("data-theme-glow"),
    sheen: root.getAttribute("data-theme-sheen"),
  });

  const block = () => document.getElementById("alepha-themes");

  const reset = () => {
    block()?.remove();
    document.cookie = "alepha-ui=; Path=/; Max-Age=0";
    root.className = "";
    root.removeAttribute("data-theme-texture");
    root.removeAttribute("data-theme-glow");
    root.removeAttribute("data-theme-sheen");
  };

  beforeEach(reset);
  afterEach(reset);

  const EXPECTED = [
    ["default", { texture: null, glow: null, sheen: null }],
    ["flat", { texture: "off", glow: "off", sheen: "off" }],
    ["still", { texture: null, glow: "off", sheen: null }],
    ["matte", { texture: null, glow: null, sheen: "off" }],
    ["loud", { texture: null, glow: null, sheen: null }],
  ] as const;

  describe("ColorScheme", () => {
    const setup = async (theme: string, themes: UiTheme[] = THEMES) => {
      const alepha = Alepha.create();
      await alepha.start();
      alepha.store.set(uiThemeListAtom, themes);
      const setTheme = (next: string) =>
        alepha.store.set(uiAtom, { ...uiAtom.options.default!, theme: next });
      setTheme(theme);

      render(<ColorScheme />, {
        wrapper: ({ children }: { children: ReactNode }) => (
          <AlephaContext.Provider value={alepha}>
            {children}
          </AlephaContext.Provider>
        ),
      });

      return { setTheme };
    };

    it.each(EXPECTED)("marks what %s turns off", async (theme, expected) => {
      await setup(theme);

      expect(marks()).toEqual(expected);
    });

    it("drops the marks when the next theme draws them all", async () => {
      const { setTheme } = await setup("flat");
      expect(marks()).toEqual({ texture: "off", glow: "off", sheen: "off" });

      await act(async () => setTheme("default"));

      expect(marks()).toEqual({ texture: null, glow: null, sheen: null });
    });

    it("follows the first theme when the selected id is unknown", async () => {
      await setup("gone", [THEMES[1]!, THEMES[0]!]);

      expect(marks()).toEqual({ texture: "off", glow: "off", sheen: "off" });
    });
  });

  describe("boot script", () => {
    const resolve = (options: unknown) =>
      (typeof options === "function" ? options() : options) as Head;

    /** Writes the data block, then runs the script: the order of the head. */
    const boot = (theme: string | undefined, themes: UiTheme[] = THEMES) => {
      if (theme) {
        document.cookie = `alepha-ui=${encodeURIComponent(
          JSON.stringify({ mode: "light", theme }),
        )}; Path=/`;
      }
      const alepha = Alepha.create().with(AlephaReactUi);
      alepha.store.set(uiThemeListAtom, themes);
      const persistence = alepha.inject(UiPersistence);

      for (const script of resolve(persistence.themes.options).script ?? []) {
        if (typeof script === "string") continue;
        const block = document.createElement("script");
        block.id = String(script.id);
        block.type = String(script.type);
        block.textContent = script.content ?? "";
        document.head.append(block);
      }

      const script = resolve(persistence.head.options).script?.[0];
      const content = typeof script === "string" ? script : script?.content;
      // oxlint-disable-next-line typescript/no-implied-eval -- runs the inline boot script as the browser would
      new Function(content ?? "")();
    };

    it.each(EXPECTED)("marks what %s turns off", (theme, expected) => {
      boot(theme);

      expect(marks()).toEqual(expected);
    });

    it("follows the first theme without a cookie, or with an unknown id", () => {
      const flatFirst = [THEMES[1]!, THEMES[2]!];

      boot(undefined, flatFirst);
      expect(marks()).toEqual({ texture: "off", glow: "off", sheen: "off" });

      reset();
      boot("gone", flatFirst);
      expect(marks()).toEqual({ texture: "off", glow: "off", sheen: "off" });
    });

    it("still paints the theme when the app declares no list", () => {
      boot("forest", []);

      expect(root.classList.contains("theme-forest")).toBe(true);
      expect(root.getAttribute("data-vision")).toBe("normal");
      expect(marks()).toEqual({ texture: null, glow: null, sheen: null });
    });

    it("writes no block when no theme turns anything off", () => {
      boot("loud", [THEMES[0]!, THEMES[4]!]);

      expect(block()).toBe(null);
      expect(marks()).toEqual({ texture: null, glow: null, sheen: null });
    });
  });
});
