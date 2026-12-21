import { Alepha } from "alepha";
import { afterEach, describe, expect, it, vi } from "vitest";

import { NativeKeyboard } from "./NativeKeyboard.ts";

describe("NativeKeyboard", () => {
  let alepha: Alepha | undefined;

  afterEach(async () => {
    await alepha?.stop();
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
  });

  const start = async () => {
    alepha = Alepha.create({ env: { LOG_LEVEL: "silent" } });
    alepha.inject(NativeKeyboard);
    await alepha.start();
  };

  it("gives the page the height the keyboard leaves", async () => {
    const view = Object.assign(new EventTarget(), {
      height: 800,
      offsetTop: 0,
    });
    vi.stubGlobal("visualViewport", view);
    await start();
    const height = () =>
      document.documentElement.style.getPropertyValue("--native-height");
    expect(height()).toBe("800px");

    view.height = 480;
    view.dispatchEvent(new Event("resize"));
    expect(height()).toBe("480px");

    await alepha?.stop();
    view.height = 800;
    view.dispatchEvent(new Event("resize"));
    expect(height()).toBe("480px");
  });

  it("leaves the field when the keyboard is hidden, not when the phone turns", async () => {
    const view = Object.assign(new EventTarget(), {
      width: 400,
      height: 800,
      offsetTop: 0,
    });
    vi.stubGlobal("visualViewport", view);
    document.body.innerHTML = "<textarea></textarea>";
    await start();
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

  it("keeps the focus in the field when its form's Send is pressed, and only there", async () => {
    document.body.innerHTML =
      '<form><textarea></textarea><button id="send">Send</button></form><button id="other">Other</button>';
    await start();
    const press = (selector: string) =>
      document
        .querySelector(selector)!
        .dispatchEvent(
          new MouseEvent("mousedown", { bubbles: true, cancelable: true }),
        );
    expect(press("#send")).toBe(true);

    document.querySelector("textarea")!.focus();
    expect(press("#send")).toBe(false);
    expect(press("#other")).toBe(true);
    expect(press("textarea")).toBe(true);
  });
});
