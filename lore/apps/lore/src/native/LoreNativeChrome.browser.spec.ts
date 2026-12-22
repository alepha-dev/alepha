import {
  MemoryStatusBarProvider,
  NativeChrome,
  StatusBarProvider,
} from "@alepha/capacitor";
import { Alepha } from "alepha";
import { afterEach, describe, it } from "vitest";

import { LoreNativeChrome } from "./LoreNativeChrome.ts";

/**
 * Lore's chrome on an Android phone. jsdom has no canvas, so a colour stays
 * as the page wrote it.
 */
class AndroidChrome extends LoreNativeChrome {
  protected override platform(): string {
    return "android";
  }

  protected override toHex(color: string): string {
    return color;
  }
}

const NIGHT = "rgb(10, 14, 22)";
const LIGHT = "rgb(255, 255, 255)";
const DARK = "rgb(10, 10, 10)";

describe("LoreNativeChrome", () => {
  const html = document.documentElement;
  let alepha: Alepha | undefined;

  afterEach(async () => {
    await alepha?.stop();
    document.body.innerHTML = "";
    html.removeAttribute("class");
    html.removeAttribute("style");
  });

  const observed = () => new Promise((done) => setTimeout(done, 0));

  it("gives the bars the opening's colour, then the app's, then the theme's", async ({
    expect,
  }) => {
    document.body.innerHTML = `<div id="root" style="background-color: ${LIGHT}"></div><div class="lore-stage" style="background-color: ${NIGHT}"></div>`;
    html.style.colorScheme = "dark";
    alepha = Alepha.create({ env: { LOG_LEVEL: "silent" } })
      .with({ provide: StatusBarProvider, use: MemoryStatusBarProvider })
      .with({ provide: NativeChrome, use: AndroidChrome });
    alepha.inject(NativeChrome);
    await alepha.start();
    await observed();
    const bars = alepha.inject(MemoryStatusBarProvider);
    expect(bars).toMatchObject({ style: "dark", color: NIGHT });

    document.querySelector(".lore-stage")!.remove();
    html.style.removeProperty("color-scheme");
    await observed();
    expect(bars).toMatchObject({ style: "light", color: LIGHT });

    document.getElementById("root")!.style.backgroundColor = DARK;
    html.classList.add("dark");
    await observed();
    expect(bars).toMatchObject({ style: "dark", color: DARK });
  });
});
