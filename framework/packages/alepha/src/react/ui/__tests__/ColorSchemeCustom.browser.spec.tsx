import { act, render } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaContext } from "alepha/react";
import type { Head } from "alepha/react/head";
import { createRoot, hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { type UiState, uiAtom } from "../atoms/uiAtom.ts";
import { uiThemeListAtom } from "../atoms/uiThemeListAtom.ts";
import { ColorScheme } from "../components/ColorScheme.tsx";
import {
  AlephaReactUi,
  UiPersistence,
  type UiTheme,
  UiThemeStorage,
} from "../index.ts";

/**
 * A theme a user made: the class of its base, and its own tokens over it. The
 * boot script paints it from this browser's copy, then `<ColorScheme/>` does,
 * and the two must agree.
 */
describe("custom theme", () => {
  const COPPER: UiTheme = {
    id: "copper",
    label: "Copper",
    base: "mona",
    glow: false,
    sheen: false,
    fontHref: "/fonts/mona.css",
    fontHrefs: ["/fonts/family-spectral.css", "/fonts/family-cinzel.css"],
    tokens: {
      light: { "--primary": "#aa5500", "--danger": "#cc0000" },
      dark: { "--primary": "#ffaa55", "--card": "#201510" },
    },
  };
  const LISTED: UiTheme[] = [
    { id: "default", label: "Default", fontHref: "/fonts/default.css" },
    { id: "mona", label: "Mona", fontHref: "/fonts/mona.css" },
  ];

  const root = document.documentElement;
  const matchMedia = window.matchMedia;

  const token = (name: string) => root.style.getPropertyValue(name);
  const fonts = () =>
    [...document.querySelectorAll('link[rel="stylesheet"]')].map((it) =>
      it.getAttribute("href"),
    );
  /**
   * Everything a theme leaves on the document.
   */
  const painted = () => ({
    classes: [...root.classList].sort(),
    style: Object.fromEntries(
      [...root.style].map((name) => [name, token(name)]),
    ),
    custom: root.getAttribute("data-theme-custom"),
    texture: root.getAttribute("data-theme-texture"),
    glow: root.getAttribute("data-theme-glow"),
    sheen: root.getAttribute("data-theme-sheen"),
    fonts: fonts(),
  });

  const reset = () => {
    for (const it of document.querySelectorAll("link, #alepha-themes")) {
      it.remove();
    }
    document.cookie = "alepha-ui=; Path=/; Max-Age=0";
    localStorage.clear();
    root.className = "";
    for (const name of root.getAttributeNames()) root.removeAttribute(name);
    window.matchMedia = matchMedia;
  };
  beforeEach(reset);
  afterEach(reset);

  const state = (ui: Partial<UiState>): UiState => ({
    ...uiAtom.options.default!,
    mode: "light",
    theme: "copper",
    ...ui,
  });

  const setup = async (ui: Partial<UiState>, themes: UiTheme[]) => {
    const alepha = Alepha.create().with(AlephaReactUi);
    await alepha.start();
    alepha.store.set(uiThemeListAtom, themes);
    alepha.store.set(uiAtom, state(ui));
    const node = (
      <AlephaContext.Provider value={alepha}>
        <ColorScheme />
      </AlephaContext.Provider>
    );
    return {
      alepha,
      node,
      set: (next: Partial<UiState>) =>
        act(async () => alepha.store.set(uiAtom, state(next))),
      list: (next: UiTheme[]) =>
        act(async () => alepha.store.set(uiThemeListAtom, next)),
    };
  };

  const keep = (theme: unknown, userId: unknown = "u1") =>
    localStorage.setItem(UiThemeStorage.KEY, JSON.stringify({ userId, theme }));

  const bootScript = (themes: UiTheme[] = LISTED) => {
    const alepha = Alepha.create().with(AlephaReactUi);
    alepha.store.set(uiThemeListAtom, themes);
    const options = alepha.inject(UiPersistence).head.options;
    const head = (typeof options === "function" ? options() : options) as Head;
    const script = head.script?.[0];
    return (typeof script === "string" ? script : script?.content) ?? "";
  };

  const boot = (ui: Partial<UiState>) => {
    document.cookie = `alepha-ui=${encodeURIComponent(
      JSON.stringify(state(ui)),
    )}; Path=/`;
    // oxlint-disable-next-line typescript/no-implied-eval -- runs the inline boot script as the browser would
    new Function(bootScript())();
  };

  describe("ColorScheme", () => {
    it("shows the base's class and the theme's own values, mode by mode", async () => {
      const { node, set } = await setup({}, [...LISTED, COPPER]);
      render(node);

      expect(painted()).toEqual({
        classes: ["theme-mona"],
        style: { "--primary": "#aa5500", "--danger": "#cc0000" },
        custom: "--primary --danger",
        texture: null,
        glow: "off",
        sheen: "off",
        fonts: [
          "/fonts/mona.css",
          "/fonts/family-spectral.css",
          "/fonts/family-cinzel.css",
        ],
      });

      await set({ mode: "dark" });

      expect(painted().classes).toEqual(["dark", "theme-mona"]);
      expect(painted().style).toEqual({
        "--primary": "#ffaa55",
        "--card": "#201510",
      });
    });

    it("follows the system mode when it changes", async () => {
      let dark = false;
      const listeners = new Set<() => void>();
      window.matchMedia = ((media: string) => ({
        media,
        get matches() {
          return dark;
        },
        addEventListener: (_: string, on: () => void) => listeners.add(on),
        removeEventListener: (_: string, on: () => void) =>
          listeners.delete(on),
      })) as never;
      const { node } = await setup({ mode: "system" }, [...LISTED, COPPER]);
      render(node);
      expect(token("--primary")).toBe("#aa5500");

      await act(async () => {
        dark = true;
        for (const on of listeners) on();
      });

      expect(token("--primary")).toBe("#ffaa55");
      expect(token("--danger")).toBe("");
    });

    it("leaves nothing behind for a theme without tokens, and keeps the sidebar width", async () => {
      root.style.setProperty("--alepha-sidebar-width", "300px");
      const { node, set } = await setup({}, [...LISTED, COPPER]);
      render(node);

      await set({ theme: "default" });

      expect(painted()).toEqual({
        classes: [],
        style: { "--alepha-sidebar-width": "300px" },
        custom: null,
        texture: null,
        glow: null,
        sheen: null,
        fonts: ["/fonts/default.css"],
      });
    });

    it("sets no signal token while the colour-blind mode is on", async () => {
      const { node, set } = await setup({ vision: "cvd" }, [COPPER]);
      render(node);

      expect(painted().style).toEqual({ "--primary": "#aa5500" });

      await set({ vision: "normal" });
      expect(token("--danger")).toBe("#cc0000");

      await set({ vision: "cvd" });
      expect(token("--danger")).toBe("");
    });

    it("shows an edited theme", async () => {
      const { node, list } = await setup({}, [COPPER]);
      render(node);

      await list([
        {
          ...COPPER,
          fontHrefs: ["/fonts/family-cinzel.css"],
          tokens: { light: { "--card": "#fff8f0" }, dark: {} },
        },
      ]);

      expect(painted().style).toEqual({ "--card": "#fff8f0" });
      expect(fonts()).toEqual(["/fonts/mona.css", "/fonts/family-cinzel.css"]);
    });

    it("loads no font of another site, and sets nothing but custom properties", async () => {
      const { node } = await setup({}, [
        {
          ...COPPER,
          fontHref: "https://example.com/a.css",
          fontHrefs: ["//example.com/b.css", "/\\example.com/c.css", "/ok.css"],
          tokens: { light: { background: "red", "--card": "#fff" }, dark: {} },
        },
      ]);
      render(node);

      expect(fonts()).toEqual(["/ok.css"]);
      expect(painted().style).toEqual({ "--card": "#fff" });
    });

    it("takes the browser's copy while the list does not hold the theme", async () => {
      keep(COPPER);
      const { node, list } = await setup({}, LISTED);
      render(node);
      expect(token("--primary")).toBe("#aa5500");

      await list([
        ...LISTED,
        { ...COPPER, tokens: { light: { "--primary": "#112233" }, dark: {} } },
      ]);

      expect(painted().style).toEqual({ "--primary": "#112233" });
    });
  });

  describe("boot script", () => {
    it.each([
      ["light", {}],
      ["dark", { mode: "dark" }],
      ["colour-blind", { vision: "cvd" }],
    ] as const)("paints what ColorScheme paints, in %s", async (_name, ui) => {
      keep(COPPER);
      boot(ui);
      const first = painted();
      expect(first.custom).not.toBe(null);
      expect(first.fonts).toHaveLength(3);

      reset();
      const { node } = await setup(ui, [COPPER]);
      render(node);

      expect(painted()).toEqual(first);
    });

    it("keeps the first paint through hydration, before the list holds the theme", async () => {
      keep(COPPER);
      boot({ sidebar: { collapsed: false, width: 280 } });
      const first = painted();
      const { node } = await setup({}, LISTED);
      const seen: string[] = [];
      const observer = new MutationObserver((records) => {
        for (const it of records) seen.push(it.attributeName ?? "head");
      });
      observer.observe(document.head, { childList: true });

      const container = document.createElement("div");
      container.innerHTML = renderToString(node);
      let app: Root | undefined;
      await act(async () => {
        app = hydrateRoot(container, node);
      });

      expect(painted()).toEqual(first);
      // No font link was taken away and put back, which would load it again.
      expect(seen).toEqual([]);
      observer.disconnect();
      await act(async () => app?.unmount());
    });

    it.each([
      ["missing", undefined],
      ["not JSON", "{"],
      ["not an object", "null"],
      ["of another shape", JSON.stringify({ theme: { id: "copper" } })],
      [
        "without a base",
        JSON.stringify({
          userId: "u1",
          theme: { ...COPPER, base: undefined },
        }),
      ],
      [
        "of another theme",
        JSON.stringify({ userId: "u1", theme: { ...COPPER, id: "other" } }),
      ],
    ])("falls back to the first theme when the copy is %s", async (_n, raw) => {
      if (raw) localStorage.setItem(UiThemeStorage.KEY, raw);

      boot({});
      expect(painted().custom).toBe(null);
      expect(painted().style).toEqual({});
      expect(root.getAttribute("data-vision")).toBe("normal");

      const { node } = await setup({}, LISTED);
      const container = document.createElement("div");
      const app = createRoot(container);
      await act(async () => app.render(node));

      expect(painted().custom).toBe(null);
      expect(fonts()).toEqual(["/fonts/default.css"]);
      await act(async () => app.unmount());
    });

    it("is the same text whatever the themes", () => {
      keep(COPPER);

      expect(bootScript([...LISTED, COPPER])).toBe(bootScript([]));
    });
  });

  describe("UiThemeStorage", () => {
    it("writes, reads and clears the copy", () => {
      const storage = Alepha.create().inject(UiThemeStorage);
      expect(storage.read()).toBe(undefined);

      storage.write({ userId: "u1", theme: { ...COPPER, base: "mona" } });
      expect(storage.read()).toEqual({ userId: "u1", theme: COPPER });

      storage.clear();
      expect(storage.read()).toBe(undefined);
    });
  });
});
