import { Alepha } from "alepha";
import { afterEach, describe, expect, it } from "vitest";

import { NativeBars } from "./NativeBars.ts";

/**
 * An Android phone that records its bars. jsdom has no canvas, so a colour
 * stays as the page wrote it.
 */
class RecordedBars extends NativeBars {
  public os = "android";
  public readonly colors: string[] = [];

  protected override platform(): string {
    return this.os;
  }

  protected override async setColor(color: string): Promise<void> {
    this.colors.push(color);
  }

  protected override toHex(color: string): string {
    return color;
  }
}

const NIGHT = "rgb(10, 14, 22)";
const LIGHT = "rgb(255, 255, 255)";
const DARK = "rgb(10, 10, 10)";

describe("NativeBars", () => {
  let alepha: Alepha | undefined;
  const html = document.documentElement;

  afterEach(async () => {
    await alepha?.stop();
    document.body.innerHTML = "";
    html.removeAttribute("class");
    html.removeAttribute("style");
  });

  const start = async (os: string) => {
    document.body.innerHTML = `<div id="root" style="background-color: ${LIGHT}"></div><div class="lore-stage" style="background-color: ${NIGHT}"></div>`;
    alepha = Alepha.create({ env: { LOG_LEVEL: "silent" } });
    const bars = alepha.inject(RecordedBars);
    bars.os = os;
    await alepha.start();
    return bars;
  };

  const observed = () => new Promise((done) => setTimeout(done, 0));

  it("takes the opening's colour, then the app's, then the theme's", async () => {
    html.style.colorScheme = "dark";
    const bars = await start("android");
    expect(bars.colors).toEqual([NIGHT]);

    document.querySelector(".lore-stage")!.remove();
    html.style.removeProperty("color-scheme");
    await observed();
    expect(bars.colors).toEqual([NIGHT, LIGHT]);

    document.getElementById("root")!.style.backgroundColor = DARK;
    html.classList.add("dark");
    await observed();
    expect(bars.colors).toEqual([NIGHT, LIGHT, DARK]);

    // The keyboard writes on the same element, and changes no colour.
    html.style.setProperty("--native-height", "480px");
    await observed();
    expect(bars.colors).toHaveLength(3);
  });

  it("leaves iOS alone, which draws the page under its bars", async () => {
    expect((await start("ios")).colors).toEqual([]);
  });
});
