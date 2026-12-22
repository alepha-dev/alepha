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

  it("brings the field the keyboard covers back in view, and only that one", async () => {
    document.body.innerHTML = "<textarea></textarea>";
    const field = document.querySelector("textarea")!;
    const shown = vi.fn();
    field.scrollIntoView = shown;
    let bottom = 700;
    field.getBoundingClientRect = () =>
      ({ top: bottom - 100, bottom }) as DOMRect;
    const view = Object.assign(new EventTarget(), {
      height: 800,
      offsetTop: 0,
    });
    vi.stubGlobal("visualViewport", view);
    await start();
    const resize = (height: number) => {
      view.height = height;
      view.dispatchEvent(new Event("resize"));
    };

    // Nobody is typing.
    resize(480);
    expect(shown).not.toHaveBeenCalled();

    resize(800);
    field.focus();
    resize(480);
    expect(shown).toHaveBeenCalledTimes(1);

    // The keyboard leaves, then comes back over a field it does not cover.
    resize(800);
    bottom = 400;
    resize(480);
    expect(shown).toHaveBeenCalledTimes(1);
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
