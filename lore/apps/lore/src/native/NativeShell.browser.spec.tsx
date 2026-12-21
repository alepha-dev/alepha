import {
  BackButtonProvider,
  CapacitorConfigProvider,
  HapticsProvider,
  MemoryBackButtonProvider,
  MemoryCapacitorConfigProvider,
  MemoryHapticsProvider,
} from "@alepha/capacitor";
import { SigilRoot } from "@alepha/lore/sigil";
import {
  PublicUrl,
  ShellExtensionRegistry,
  SignedOutScreenSlot,
} from "@lore/core/web";
import { Alepha } from "alepha";
import { RootComponentsProvider } from "alepha/react/router";
import { afterEach, describe, expect, it } from "vitest";

import { NativePublicUrl } from "./NativePublicUrl.ts";
import { NativeShell } from "./NativeShell.ts";

describe("NativeShell", () => {
  let alepha: Alepha | undefined;

  afterEach(async () => {
    document.body.innerHTML = "";
    await alepha?.stop();
  });

  const start = async () => {
    alepha = Alepha.create({ env: { LOG_LEVEL: "silent" } })
      .with({ provide: HapticsProvider, use: MemoryHapticsProvider })
      .with({ provide: BackButtonProvider, use: MemoryBackButtonProvider });
    alepha
      .inject(RootComponentsProvider)
      .rootComponents.push(<SigilRoot key="sigil" />, <i key="kept" />);
    alepha.inject(NativeShell);
    await alepha.start();
    return alepha;
  };

  it("adds the first page and the tab bar, and takes the feedback button away", async () => {
    const app = await start();
    expect(app.inject(SignedOutScreenSlot).Screen).toBeTruthy();
    expect(
      app
        .inject(ShellExtensionRegistry)
        .projectOverlays()
        .map((it) => it.key),
    ).toEqual(["native-tabs"]);
    expect(
      app
        .inject(RootComponentsProvider)
        .rootComponents.map((node) => (node as { key?: string }).key),
    ).toEqual(["kept"]);
  });

  it("closes the topmost dialog on the back button, and says when there is none", async () => {
    const app = await start();
    const back = app
      .inject(NativeShell)
      ["closeTopmost"].bind(app.inject(NativeShell));
    expect(back()).toBe(false);

    document.body.innerHTML =
      '<div role="dialog" id="sheet"></div><div role="menu" id="menu"></div><div role="dialog" data-closed></div>';
    const closed: string[] = [];
    document.addEventListener(
      "keydown",
      (event) => {
        const target = event.target as HTMLElement;
        if (event.key === "Escape") {
          closed.push(target.id);
          target.remove();
        }
      },
      { once: false },
    );
    expect(back()).toBe(true);
    expect(back()).toBe(true);
    expect(closed).toEqual(["menu", "sheet"]);
    expect(back()).toBe(false);
  });

  it("shakes for a form that went through and an error nobody handled", async () => {
    const app = await start();
    const emit = app.events.emit.bind(app.events) as any;
    await emit("react:action:success", { type: "form" });
    await emit("react:action:success", { type: "custom" });
    await emit("react:action:error", { error: new Error("x"), handled: true });
    await emit("react:action:error", { error: new Error("x") });
    expect(app.inject(MemoryHapticsProvider).calls).toEqual([
      "notification:success",
      "notification:error",
    ]);
  });

  it("copies a link to the public Lore, not to the phone", async () => {
    alepha = Alepha.create({ env: { LOG_LEVEL: "silent" } })
      .with({
        provide: CapacitorConfigProvider,
        use: MemoryCapacitorConfigProvider,
      })
      .with({ provide: PublicUrl, use: NativePublicUrl });
    alepha.inject(MemoryCapacitorConfigProvider).config = {
      appId: "app.alepha.lore",
      variant: "production",
      scheme: "app.alepha.lore",
      mode: "bundled",
      apiUrl: "https://lore.alepha.app",
      env: {},
    };
    expect(alepha.inject(PublicUrl).of("/acme/quests/12")).toBe(
      "https://lore.alepha.app/acme/quests/12",
    );
  });
});
