import { Alepha } from "alepha";
import {
  AlephaReactUi,
  uiAtom,
  uiThemeListAtom,
  UiThemeStorage,
} from "alepha/react/ui";
import { currentUserAtom } from "alepha/security";
import { LinkProvider } from "alepha/server/links";
import { afterEach, beforeEach, describe, it } from "vitest";

import { UserPreferenceChanges } from "../../../api/schemas/UserPreferenceChanges.ts";
import type { UserPreferenceChange } from "../../../api/schemas/userPreferenceChangeSchema.ts";
import { USER_PREFERENCE_MAX_BYTES } from "../../../api/schemas/userPreferenceSchema.ts";
import type { CustomTheme } from "../../../schemas/customThemeSchema.ts";
import type { ThemeColors } from "../../../schemas/themeColorsSchema.ts";
import { MemberThemes } from "./MemberThemes.ts";

const ADA = "ada-id";
const BEN = "ben-id";

/**
 * The preferences the server holds, by user: what every browser of the specs
 * shares.
 */
class Server {
  static values = new Map<string, Record<string, unknown>>();
  static down = false;
  /**
   * Holds every read's answer, taken when it was asked, until it is released.
   */
  static gate?: Promise<void>;

  static themes(userId: string): CustomTheme[] {
    return (Server.values.get(userId)?.themes ?? []) as CustomTheme[];
  }
}

class FakeLinkProvider extends LinkProvider {
  protected get userId() {
    return this.alepha.store.get(currentUserAtom)?.id ?? "";
  }

  // matches the real client's own loose virtual-action shape
  override client(): any {
    return {
      getMyPreference: async () => {
        if (Server.down) throw new TypeError("Failed to fetch");
        const value = Server.values.get(this.userId) ?? null;
        await Server.gate;
        return { key: MemberThemes.KEY, value };
      },
      changeMyPreference: async (request: { body: UserPreferenceChange }) => {
        if (Server.down) throw new TypeError("Failed to fetch");
        const value = UserPreferenceChanges.apply(
          Server.values.get(this.userId) ?? {},
          request.body,
        );
        Server.values.set(this.userId, value);
        return { key: MemberThemes.KEY, value };
      },
    };
  }
}

const COLORS: ThemeColors = {
  primary: "#aa3355",
  background: "#fff8f0",
  card: "#ffffff",
  sidebar: "#f4ece4",
  text: "#221111",
  mutedText: "#665555",
  border: "#ddcccc",
  danger: "#cc2200",
};

const theme = (name: string, more: Partial<CustomTheme> = {}): CustomTheme => ({
  id: `custom-${name.toLowerCase()}`,
  name,
  base: "forest",
  ...more,
});

/**
 * One browser tab. Tabs of a spec share the browser's `localStorage`.
 */
const tab = async (userId = ADA) => {
  const alepha = Alepha.create()
    .with({ provide: LinkProvider, use: FakeLinkProvider })
    .with(AlephaReactUi);
  const themes = alepha.inject(MemberThemes);
  await alepha.start();
  alepha.store.set(uiThemeListAtom, [
    { id: "default", label: "Neutral" },
    { id: "forest", label: "Forest" },
  ]);
  const signIn = (id: string) =>
    alepha.store.set(currentUserAtom, { id, roles: [] });
  signIn(userId);
  return {
    alepha,
    themes,
    signIn,
    copy: () => alepha.inject(UiThemeStorage).read(),
    labels: () => alepha.store.get(uiThemeListAtom).map((it) => it.label),
    selected: () => alepha.store.get(uiAtom).theme,
    select: (id: string) =>
      alepha.store.set(uiAtom, { ...alepha.store.get(uiAtom), theme: id }),
  };
};

describe("MemberThemes", () => {
  const reset = () => {
    Server.values.clear();
    Server.down = false;
    Server.gate = undefined;
    localStorage.clear();
    document.cookie = "alepha-ui=; max-age=0; path=/";
  };
  beforeEach(reset);
  afterEach(reset);

  it("lists a theme saved on one device on another, for the same member only", async ({
    expect,
  }) => {
    const phone = await tab();
    await expect(phone.themes.save(theme("Dusk"))).resolves.toBe("saved");

    const laptop = await tab();
    await laptop.themes.load(ADA);
    expect(laptop.labels()).toEqual(["Neutral", "Forest", "Dusk"]);

    const other = await tab(BEN);
    await other.themes.load(BEN);
    expect(other.labels()).toEqual(["Neutral", "Forest"]);
  });

  it("selects the theme it saves, and keeps this browser's copy of it", async ({
    expect,
  }) => {
    const { themes, selected, copy } = await tab();
    await themes.save(theme("Dusk", { colors: { light: COLORS } }));

    expect(selected()).toBe("custom-dusk");
    expect(copy()).toMatchObject({
      userId: ADA,
      theme: { id: "custom-dusk", base: "forest" },
    });
    expect(copy()!.theme.tokens!.light["--primary"]).toBe("#aa3355");
  });

  it("renames a theme in place of the old name, under the same id", async ({
    expect,
  }) => {
    const { themes, labels, copy } = await tab();
    await themes.save(theme("Dusk"));
    await themes.save({ ...theme("Dusk"), name: "Dawn" });

    expect(Server.themes(ADA)).toEqual([{ ...theme("Dusk"), name: "Dawn" }]);
    expect(labels()).toEqual(["Neutral", "Forest", "Dawn"]);
    expect(copy()!.theme.label).toBe("Dawn");
  });

  it("keeps the themes two tabs save without having read each other's", async ({
    expect,
  }) => {
    const one = await tab();
    const two = await tab();
    await Promise.all([one.themes.load(ADA), two.themes.load(ADA)]);
    await one.themes.save(theme("Dusk"));
    await two.themes.save(theme("Dawn"));

    expect(Server.themes(ADA).map((it) => it.name)).toEqual(["Dusk", "Dawn"]);
    expect(two.labels()).toEqual(["Neutral", "Forest", "Dusk", "Dawn"]);
  });

  it("leaves the copy of the theme another tab selected, and refreshes it", async ({
    expect,
  }) => {
    const one = await tab();
    const two = await tab();
    await Promise.all([one.themes.load(ADA), two.themes.load(ADA)]);
    await one.themes.save(theme("Dusk"));
    await two.themes.load(ADA);
    expect(two.selected()).toBe("default");
    expect(two.copy()?.theme.id).toBe("custom-dusk");

    Server.values.set(ADA, { themes: [theme("Dusk", { base: "default" })] });
    await two.themes.load(ADA);
    expect(two.copy()?.theme.base).toBe("default");

    Server.values.set(ADA, { themes: [] });
    await two.themes.load(ADA);
    expect(two.copy()).toBeUndefined();
  });

  it("takes the copy back when it saves the theme it already has", async ({
    expect,
  }) => {
    const one = await tab();
    const two = await tab();
    await one.themes.save(theme("Dusk"));
    await two.themes.save(theme("Dawn"));
    expect(one.copy()?.theme.id).toBe("custom-dawn");
    await one.themes.save(theme("Dusk", { radius: 0 }));
    expect(one.copy()?.theme.id).toBe("custom-dusk");
  });

  it("refuses a name another theme has, saved in another tab included", async ({
    expect,
  }) => {
    const one = await tab();
    const two = await tab();
    await one.themes.save(theme("Dusk"));

    await expect(
      two.themes.save({ ...theme("Dusk"), id: "custom-2" }),
    ).resolves.toBe("nameTaken");
    expect(Server.themes(ADA)).toEqual([theme("Dusk")]);
  });

  it("refuses an eleventh theme, and still changes one of the ten", async ({
    expect,
  }) => {
    const { themes } = await tab();
    Server.values.set(ADA, {
      themes: Array.from({ length: 10 }, (_, i) => theme(`T${i}`)),
    });

    await expect(themes.save(theme("Eleven"))).resolves.toBe("limit");
    expect(Server.themes(ADA)).toHaveLength(10);
    await expect(themes.save(theme("T3", { radius: 0 }))).resolves.toBe(
      "saved",
    );
    expect(Server.themes(ADA)[3]).toEqual(theme("T3", { radius: 0 }));
  });

  it("fits ten themes with every setting changed under the size cap", async ({
    expect,
  }) => {
    const { themes } = await tab();
    for (let i = 0; i < MemberThemes.MAX; i++) {
      await themes.save({
        id: themes.newId(),
        name: `${i}`.padEnd(40, "語"),
        base: "lavandula",
        colors: { light: COLORS, dark: COLORS },
        fonts: {
          text: "ibm-plex-sans",
          heading: "host-grotesk",
          code: "ibm-plex-mono",
        },
        radius: 16,
        shadow: 200,
        texture: false,
        glow: false,
        sheen: false,
        uppercaseHeadings: false,
      });
    }

    expect(Server.themes(ADA)).toHaveLength(10);
    const json = JSON.stringify(Server.values.get(ADA));
    expect(new TextEncoder().encode(json).length).toBeLessThan(
      USER_PREFERENCE_MAX_BYTES,
    );
  });

  it("skips the entries that no longer validate and lists the others", async ({
    expect,
  }) => {
    Server.values.set(ADA, {
      themes: [
        theme("Dusk"),
        { ...theme("Bad"), base: "gone" },
        null,
        { ...theme("Worse"), radius: 7 },
        { ...theme("Twin"), id: "custom-dusk" },
        theme("Dawn"),
      ],
    });
    const { themes, labels } = await tab();
    await themes.load(ADA);

    expect(labels()).toEqual(["Neutral", "Forest", "Dusk", "Dawn"]);
  });

  it("goes back to the base when the selected theme is deleted here", async ({
    expect,
  }) => {
    const { themes, selected, copy, labels } = await tab();
    await themes.save(theme("Dusk"));
    await themes.delete("custom-dusk");

    expect(Server.themes(ADA)).toEqual([]);
    expect(labels()).toEqual(["Neutral", "Forest"]);
    expect(selected()).toBe("forest");
    expect(copy()).toBeUndefined();
  });

  it("goes back to the base when it was deleted on another device", async ({
    expect,
  }) => {
    const { themes, selected, copy } = await tab();
    await themes.save(theme("Dusk"));
    Server.values.set(ADA, { themes: [] });
    // A page loaded again: only the cookie and the copy name the theme.
    const reloaded = await tab();
    reloaded.select("custom-dusk");
    await reloaded.themes.load(ADA);

    expect(reloaded.selected()).toBe("forest");
    expect(reloaded.copy()).toBeUndefined();
    // The tab left open finds out at its next read.
    await themes.load(ADA);
    expect(selected()).toBe("forest");
    expect(copy()).toBeUndefined();
  });

  it("keeps the theme and the copy when the read fails", async ({ expect }) => {
    const first = await tab();
    await first.themes.save(theme("Dusk"));
    const reloaded = await tab();
    reloaded.select("custom-dusk");
    Server.down = true;

    await expect(reloaded.themes.load(ADA)).rejects.toThrow("Failed to fetch");
    expect(reloaded.selected()).toBe("custom-dusk");
    expect(reloaded.copy()!.theme.id).toBe("custom-dusk");
  });

  it("takes the newer version another device saved", async ({ expect }) => {
    const { themes, copy } = await tab();
    await themes.save(theme("Dusk"));
    Server.values.set(ADA, { themes: [theme("Dusk", { radius: 0 })] });
    await themes.load(ADA);

    expect(copy()!.theme.tokens!.light["--radius"]).toBe("0rem");
  });

  it("ignores a read that started before a save", async ({ expect }) => {
    const { themes, labels, selected } = await tab();
    let release = () => {};
    Server.gate = new Promise((resolve) => {
      release = resolve;
    });
    const reading = themes.load(ADA);
    Server.gate = undefined;
    await themes.save(theme("Dusk"));
    release();
    await reading;

    expect(labels()).toContain("Dusk");
    expect(selected()).toBe("custom-dusk");
  });

  it("follows the picker: a copy of the selected theme, none for a built-in one", async ({
    expect,
  }) => {
    const { themes, select, copy } = await tab();
    await themes.save(theme("Dusk"));
    await themes.save(theme("Dawn"));
    select("custom-dusk");
    await expect.poll(() => copy()?.theme.id).toBe("custom-dusk");
    select("default");
    await expect.poll(() => copy()).toBeUndefined();
  });

  it("goes back to the base and forgets everything on sign-out", async ({
    expect,
  }) => {
    const { alepha, themes, selected, copy, labels } = await tab();
    await themes.save(theme("Dusk"));
    await alepha.events.emit("react:auth:logout:before", {});

    expect(selected()).toBe("forest");
    expect(copy()).toBeUndefined();
    expect(labels()).toEqual(["Neutral", "Forest"]);
  });

  it("leaves a built-in theme selected on sign-out", async ({ expect }) => {
    const { alepha, themes, select, selected } = await tab();
    await themes.load(ADA);
    select("forest");
    await alepha.events.emit("react:auth:logout:before", {});

    expect(selected()).toBe("forest");
  });

  it("keeps the copy of a session that only expired, for the same person", async ({
    expect,
  }) => {
    const { themes, selected, copy, labels } = await tab();
    await themes.save(theme("Dusk"));
    themes.forget();
    expect(selected()).toBe("custom-dusk");
    expect(copy()!.userId).toBe(ADA);

    await themes.load(ADA);
    expect(selected()).toBe("custom-dusk");
    expect(labels()).toContain("Dusk");
  });

  it("drops the previous person's theme before it asks for the next one's", async ({
    expect,
  }) => {
    const { themes, signIn, selected, copy, labels } = await tab();
    await themes.save(theme("Dusk"));
    themes.forget();
    signIn(BEN);
    Server.down = true;

    await expect(themes.load(BEN)).rejects.toThrow("Failed to fetch");
    expect(selected()).toBe("forest");
    expect(copy()).toBeUndefined();
    expect(labels()).toEqual(["Neutral", "Forest"]);
  });
});
