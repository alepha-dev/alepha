import { $hook, $inject, Alepha } from "alepha";
import { CryptoProvider } from "alepha/crypto";
import {
  uiAtom,
  type UiTheme,
  uiThemeListAtom,
  UiThemeStorage,
} from "alepha/react/ui";
import { currentUserAtom } from "alepha/security";
import { $client } from "alepha/server/links";

import type { UserPreferenceController } from "../../../api/controllers/UserPreferenceController.ts";
import { CustomThemes } from "../../../schemas/CustomThemes.ts";
import {
  type CustomTheme,
  customThemeSchema,
} from "../../../schemas/customThemeSchema.ts";

/**
 * What became of a save. `"limit"` and `"nameTaken"` changed nothing: the
 * member has something to do about them. A request that fails throws.
 */
export type MemberThemeSave = "saved" | "limit" | "nameTaken";

/**
 * The signed-in member's custom themes (#E269): kept in one of their
 * preferences, as a list of named entries the server changes one name at a
 * time, and added to `uiThemeListAtom` after the built-in themes.
 *
 * In the browser only: a rendered page is shared by the page cache, and never
 * holds one member's themes.
 *
 * It also keeps this browser's copy of the selected theme (`UiThemeStorage`)
 * in step, which the boot script paints before any of this has loaded.
 */
export class MemberThemes {
  /**
   * The preference the themes are kept under.
   */
  public static readonly KEY = "lor.themes";

  /**
   * How many themes a member may have. Checked here and not on the server,
   * whose endpoint is every preference's and knows its size cap only: ten full
   * themes fit under it.
   */
  public static readonly MAX = 10;

  protected readonly alepha = $inject(Alepha);
  protected readonly crypto = $inject(CryptoProvider);
  protected readonly storage = $inject(UiThemeStorage);
  protected readonly preferences = $client<UserPreferenceController>();

  /**
   * Whose themes are held, once their list was read.
   */
  protected userId?: string;
  protected themes: CustomTheme[] = [];

  /**
   * Counts what makes a read under way out of date: a write, or another user.
   */
  protected revision = 0;

  protected readonly onSelect = $hook({
    on: "state:mutated",
    handler: ({ key }) => {
      if (key === uiAtom.key && this.userId) this.keepCopy();
    },
  });

  protected readonly onLogout = $hook({
    on: "react:auth:logout:before",
    handler: () => {
      const { theme } = this.alepha.store.get(uiAtom);
      this.fallBack(theme, this.themes);
      this.storage.clear();
      this.forget();
    },
  });

  /**
   * A saved theme, by id.
   */
  public get(id: string): CustomTheme | undefined {
    return this.themes.find((it) => it.id === id);
  }

  /**
   * The built-in theme behind a custom one: from this browser's copy when the
   * list was not read.
   */
  public baseOf(id: string, known = this.themes): string | undefined {
    const copy = this.storage.read()?.theme;
    return (
      known.find((it) => it.id === id)?.base ??
      (copy?.id === id ? copy.base : undefined)
    );
  }

  /**
   * An id for a theme not saved yet. It is what the `alepha-ui` cookie names,
   * so a theme keeps it for good.
   */
  public newId(): string {
    return `custom-${this.crypto.randomUUID()}`;
  }

  /**
   * Read the member's themes. A failure throws and changes nothing: the theme
   * on screen may still exist.
   */
  public async load(userId: string): Promise<void> {
    this.enter(userId);
    const revision = this.revision;
    const value = await this.read();
    if (revision === this.revision) this.adopt(userId, value);
  }

  /**
   * Let go of the themes held in this tab. The browser's copy stays: a session
   * that only expired is the same person's when they sign back in.
   */
  public forget(): void {
    this.revision += 1;
    this.userId = undefined;
    this.themes = [];
    this.publish();
  }

  /**
   * Save a theme, new or changed, and select it.
   *
   * The list is read again first: another tab may have added a theme since,
   * and the name an older version of this one was saved under is only known
   * there.
   */
  public async save(theme: CustomTheme): Promise<MemberThemeSave> {
    const saved = this.parse(await this.read());
    const others = saved.filter((it) => it.id !== theme.id);
    if (others.some((it) => it.name === theme.name)) return "nameTaken";
    if (others.length >= MemberThemes.MAX) return "limit";
    const renamed = saved.filter(
      (it) => it.id === theme.id && it.name !== theme.name,
    );
    await this.change({
      ...(renamed.length > 0 && { remove: renamed.map((it) => it.name) }),
      set: [theme],
    });
    this.select(theme.id);
    return "saved";
  }

  /**
   * Delete a theme. The page goes back to its base when it was selected.
   */
  public async delete(id: string): Promise<void> {
    const saved = this.parse(await this.read());
    await this.change({
      remove: saved.filter((it) => it.id === id).map((it) => it.name),
    });
  }

  protected async read(): Promise<unknown> {
    const { value } = await this.preferences.getMyPreference({
      params: { key: MemberThemes.KEY },
    });
    return value;
  }

  protected async change(themes: {
    set?: CustomTheme[];
    remove?: string[];
  }): Promise<void> {
    const userId = this.alepha.store.get(currentUserAtom)?.id;
    const { value } = await this.preferences.changeMyPreference({
      params: { key: MemberThemes.KEY },
      body: { entries: { themes } },
    });
    if (!userId || this.alepha.store.get(currentUserAtom)?.id !== userId) {
      return;
    }
    this.revision += 1;
    this.adopt(userId, value);
  }

  /**
   * Somebody is signed in: what another person left in this browser goes
   * before anything is asked of the server.
   */
  protected enter(userId: string): void {
    if (this.userId && this.userId !== userId) this.forget();
    const copy = this.storage.read();
    if (copy && copy.userId !== userId) {
      this.fallBack(copy.theme.id, []);
      this.storage.clear();
    }
  }

  /**
   * Take what the server holds as the member's themes.
   */
  protected adopt(userId: string, value: unknown): void {
    const before = this.themes;
    this.userId = userId;
    this.themes = this.parse(value);
    this.publish();
    const { theme } = this.alepha.store.get(uiAtom);
    const listed = this.alepha.store
      .get(uiThemeListAtom)
      .some((it) => it.id === theme);
    // Deleted, here or on another device.
    if (!listed) this.fallBack(theme, before);
    this.refreshCopy();
  }

  /**
   * The valid themes of a saved list, one bad entry never costing the others.
   */
  protected parse(value: unknown): CustomTheme[] {
    const list = (value as { themes?: unknown } | null)?.themes;
    const themes = new Map<string, CustomTheme>();
    for (const entry of Array.isArray(list) ? list : []) {
      const { success, data } = customThemeSchema.safeParse(entry);
      if (success && !themes.has(data.id)) themes.set(data.id, data);
    }
    return [...themes.values()];
  }

  protected publish(): void {
    const builtIn = this.alepha.store
      .get(uiThemeListAtom)
      .filter((it) => it.base === undefined);
    this.alepha.store.set(uiThemeListAtom, [
      ...builtIn,
      ...this.themes.map((it): UiTheme => CustomThemes.toUiTheme(it)),
    ]);
  }

  /**
   * Written even when this tab has the theme already: another tab may have
   * selected a different one since, in the cookie and the copy they share.
   */
  protected select(theme: string): void {
    this.alepha.store.set(uiAtom, {
      ...this.alepha.store.get(uiAtom),
      theme,
    });
  }

  /**
   * Select the base of the theme `id` when that theme is the selected one, and
   * the first built-in theme when nothing says what its base was.
   */
  protected fallBack(id: string, known: CustomTheme[]): void {
    const list = this.alepha.store.get(uiThemeListAtom);
    if (this.alepha.store.get(uiAtom).theme !== id) return;
    if (list.some((it) => it.id === id && it.base === undefined)) return;
    this.select(this.baseOf(id, known) ?? list[0]?.id ?? "default");
  }

  /**
   * Bring this browser's copy up to date with the list just read. It stays the
   * theme it is: the tabs share it, and this one does not see what another has
   * selected since.
   */
  protected refreshCopy(): void {
    const copy = this.storage.read();
    if (!copy) return this.keepCopy();
    const saved = this.get(copy.theme.id);
    if (this.userId && saved) {
      this.storage.write({
        userId: this.userId,
        theme: CustomThemes.toUiTheme(saved),
      });
    } else {
      this.storage.clear();
    }
  }

  /**
   * Make this browser's copy the selected theme, or nothing when that is a
   * built-in one.
   */
  protected keepCopy(): void {
    const selected = this.get(this.alepha.store.get(uiAtom).theme);
    if (this.userId && selected) {
      this.storage.write({
        userId: this.userId,
        theme: CustomThemes.toUiTheme(selected),
      });
    } else {
      this.storage.clear();
    }
  }
}
