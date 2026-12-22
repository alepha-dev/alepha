import { Alepha } from "alepha";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PhoneKeyboard } from "./PhoneKeyboard.ts";

describe("PhoneKeyboard", () => {
  let alepha: Alepha | undefined;

  afterEach(async () => {
    await alepha?.stop();
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
  });

  const start = async (coarse: boolean) => {
    vi.stubGlobal("matchMedia", () => ({ matches: coarse }));
    alepha = Alepha.create({ env: { LOG_LEVEL: "silent" } });
    alepha.inject(PhoneKeyboard);
    await alepha.start();
  };

  it("leaves the field when the keyboard is hidden, not when the phone turns", async () => {
    const view = Object.assign(new EventTarget(), {
      width: 400,
      height: 800,
      offsetTop: 0,
    });
    vi.stubGlobal("visualViewport", view);
    document.body.innerHTML = "<textarea></textarea>";
    await start(true);
    const field = document.querySelector("textarea")!;
    const resize = async (width: number, ...heights: number[]) => {
      for (const height of heights) {
        Object.assign(view, { width, height });
        view.dispatchEvent(new Event("resize"));
      }
      await new Promise((done) => setTimeout(done, 250));
      return document.activeElement === field;
    };
    field.focus();
    // What an Android keyboard coming up says.
    expect(await resize(400, 160, 480)).toBe(true);
    expect(await resize(400, 520)).toBe(true);
    expect(await resize(800, 200)).toBe(true);
    expect(await resize(400, 480)).toBe(true);
    expect(await resize(400, 800)).toBe(false);
  });

  it("keeps the focus when a desktop window grows", async () => {
    const view = Object.assign(new EventTarget(), { width: 400, height: 400 });
    vi.stubGlobal("visualViewport", view);
    document.body.innerHTML = "<textarea></textarea>";
    await start(false);
    const field = document.querySelector("textarea")!;
    field.focus();
    view.height = 900;
    view.dispatchEvent(new Event("resize"));
    await new Promise((done) => setTimeout(done, 250));
    expect(document.activeElement).toBe(field);
  });
});
