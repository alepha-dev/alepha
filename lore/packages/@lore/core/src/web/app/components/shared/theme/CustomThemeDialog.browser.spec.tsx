import { DialogProvider } from "@alepha/ui";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactForm } from "alepha/react/form";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import {
  AlephaReactUi,
  uiAtom,
  uiThemeListAtom,
  UiThemeStorage,
} from "alepha/react/ui";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import { CustomThemes } from "../../../../../schemas/CustomThemes.ts";
import type { CustomTheme } from "../../../../../schemas/customThemeSchema.ts";
import { I18n } from "../../../services/I18n.ts";
import {
  type MemberThemeSave,
  MemberThemes,
} from "../../../services/MemberThemes.ts";
import CustomThemeDialog from "./CustomThemeDialog.tsx";

class FakeMemberThemes extends MemberThemes {
  answer: MemberThemeSave | Error = "saved";
  saved: CustomTheme[] = [];
  deleted: string[] = [];

  hold(themes: CustomTheme[]): void {
    this.themes = themes;
    this.publish();
  }

  override async save(theme: CustomTheme): Promise<MemberThemeSave> {
    if (this.answer instanceof Error) throw this.answer;
    this.saved.push(theme);
    return this.answer;
  }

  override async delete(id: string): Promise<void> {
    this.deleted.push(id);
  }
}

const DUSK: CustomTheme = {
  id: "custom-dusk",
  name: "Dusk",
  base: "forest",
  radius: 0,
};

describe("CustomThemeDialog", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (
    options: {
      theme?: string;
      edit?: string;
      lang?: string;
      held?: CustomTheme[];
    } = {},
  ) => {
    alepha = Alepha.create()
      .with({ provide: MemberThemes, use: FakeMemberThemes })
      .with(AlephaReact)
      .with(AlephaReactForm)
      .with(AlephaReactUi)
      .with(AlephaReactI18n);
    alepha.inject(I18n);
    const themes = alepha.inject(MemberThemes) as FakeMemberThemes;
    await alepha.start();
    await alepha.inject(I18nProvider).setLang(options.lang ?? "en");
    alepha.store.set(uiThemeListAtom, [
      { id: "default", label: "Neutral" },
      { id: "forest", label: "Forest" },
    ]);
    themes.hold(options.held ?? [DUSK]);
    alepha.store.set(uiAtom, {
      ...alepha.store.get(uiAtom),
      mode: "light",
      theme: options.theme ?? "default",
    });
    let closed = 0;
    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <CustomThemeDialog
            themeId={options.edit}
            onClose={() => {
              closed += 1;
            }}
          />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
    await screen.findByTestId("custom-theme-dialog");
    return { themes, closed: () => closed };
  };

  const field = (label: string) =>
    screen.getByRole("textbox", { name: label }) as HTMLInputElement;
  const type = (label: string, value: string) =>
    fireEvent.change(field(label), { target: { value } });
  const press = (name: string) =>
    fireEvent.click(screen.getByRole("button", { name }));
  const token = (name: string) =>
    screen.getByTestId("custom-theme-preview").style.getPropertyValue(name);

  it("starts a new theme from the built-in one in use, and saves only what changed", async ({
    expect,
  }) => {
    const { themes, closed } = await mount({ theme: "forest" });
    expect(field("Name").value).toBe("My theme");
    expect(field("Primary").value).toBe("#146720");

    fireEvent.click(screen.getByRole("switch", { name: "Glow" }));
    press("Save and use");

    await waitFor(() => expect(closed()).toBe(1));
    expect(themes.saved).toEqual([
      {
        id: expect.stringMatching(/^custom-/),
        name: "My theme",
        base: "forest",
        glow: false,
      },
    ]);
  });

  it("copies the custom theme in use, under a new name and id", async ({
    expect,
  }) => {
    const { themes, closed } = await mount({ theme: DUSK.id });
    press("Save and use");

    await waitFor(() => expect(closed()).toBe(1));
    expect(themes.saved[0]).toMatchObject({
      name: "My theme",
      base: "forest",
      radius: 0,
    });
    expect(themes.saved[0]!.id).not.toBe(DUSK.id);
  });

  it("starts from the base of the browser's copy while the list is not read", async ({
    expect,
  }) => {
    localStorage.setItem(
      UiThemeStorage.KEY,
      JSON.stringify({ userId: "ada", theme: CustomThemes.toUiTheme(DUSK) }),
    );
    await mount({ theme: DUSK.id, held: [] });
    localStorage.clear();

    expect(
      screen.getByRole("combobox", { name: "Start from" }).textContent,
    ).toContain("Forest");
  });

  it("says on opening that the ten themes are there, and not when it edits one", async ({
    expect,
  }) => {
    const held = Array.from({ length: 10 }, (_, i) => ({
      ...DUSK,
      id: `custom-${i}`,
      name: `T${i}`,
    }));
    await mount({ held });
    expect(screen.getByText(/You can have 10 custom themes/)).toBeTruthy();
    cleanup();
    await alepha?.stop();
    await mount({ held, edit: "custom-3" });
    expect(screen.queryByText(/You can have 10 custom themes/)).toBeNull();
  });

  it("numbers the name when it is taken", async ({ expect }) => {
    expect(CustomThemeDialog.freeName("My theme", ["Dusk"])).toBe("My theme");
    expect(
      CustomThemeDialog.freeName("My theme", ["My theme", "My theme 2"]),
    ).toBe("My theme 3");
  });

  it("shows every change in the preview at once, and leaves the page alone", async ({
    expect,
  }) => {
    const { themes, closed } = await mount();
    type("Primary", "#AA3355");

    expect(token("--primary")).toBe("#aa3355");
    expect(document.documentElement.style.getPropertyValue("--primary")).toBe(
      "",
    );
    press("Cancel");
    expect(closed()).toBe(1);
    expect(themes.saved).toEqual([]);
  });

  it("keeps the last whole colour while another is typed", async ({
    expect,
  }) => {
    await mount();
    type("Primary", "#aa3355");
    type("Primary", "#aa33");

    expect(token("--primary")).toBe("#aa3355");
    expect(field("Primary").getAttribute("aria-invalid")).toBe("true");
    fireEvent.blur(field("Primary"));
    expect(field("Primary").value).toBe("#aa3355");
  });

  it("reads three digits on leaving the field only", async ({ expect }) => {
    await mount();
    type("Primary", "#146720");
    type("Primary", "#aa3");
    expect(token("--primary")).toBe("#146720");
    type("Primary", "#aa335");
    fireEvent.blur(field("Primary"));
    expect(field("Primary").value).toBe("#146720");

    type("Primary", "#aa3");
    fireEvent.blur(field("Primary"));
    expect(field("Primary").value).toBe("#aaaa33");
    expect(token("--primary")).toBe("#aaaa33");
  });

  it("edits light and dark apart, and previews either", async ({ expect }) => {
    const { themes, closed } = await mount();
    type("Primary", "#aa3355");
    fireEvent.click(screen.getByRole("radio", { name: "Dark" }));
    expect(
      screen.getByTestId("custom-theme-preview").getAttribute("data-mode"),
    ).toBe("dark");
    expect(field("Primary").value).toBe("#2d72d2");
    type("Primary", "#66ddaa");
    expect(token("--primary")).toBe("#66ddaa");
    press("Save and use");

    await waitFor(() => expect(closed()).toBe(1));
    expect(themes.saved[0]!.colors!.light!.primary).toBe("#aa3355");
    expect(themes.saved[0]!.colors!.dark!.primary).toBe("#66ddaa");
  });

  it("flags a low contrast, and saves all the same", async ({ expect }) => {
    const { themes, closed } = await mount();
    type("Text", "#bbbbbb");

    const rows = within(screen.getByRole("list", { name: "Contrast" }));
    expect(rows.getByText(/^Text: hard to read \(1\.9:1/)).toBeDefined();
    press("Save and use");
    await waitFor(() => expect(closed()).toBe(1));
    expect(themes.saved).toHaveLength(1);
  });

  it("asks before another base replaces what was changed", async ({
    expect,
  }) => {
    await mount({ theme: "forest", edit: DUSK.id });
    const pick = async (name: string) => {
      fireEvent.click(screen.getByRole("combobox", { name: "Start from" }));
      fireEvent.click(await screen.findByRole("option", { name }));
    };
    await pick("Neutral");
    const refuse = await screen.findByRole("alertdialog");
    fireEvent.click(within(refuse).getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(
        screen.getByRole("combobox", { name: "Start from" }).textContent,
      ).toContain("Forest"),
    );
    expect(token("--radius")).toBe("0rem");

    await pick("Neutral");
    const accept = await screen.findByRole("alertdialog");
    fireEvent.click(within(accept).getByRole("button", { name: "Replace" }));
    await waitFor(() => expect(token("--radius")).toBe("0.625rem"));
    expect(field("Primary").value).toBe("#2d72d2");
    expect(field("Name").value).toBe("Dusk");
  });

  it("puts everything back to the base but the name", async ({ expect }) => {
    await mount({ edit: DUSK.id });
    type("Name", "Dawn");
    expect(token("--radius")).toBe("0rem");
    press("Reset");

    await waitFor(() => expect(token("--radius")).toBe("1rem"));
    expect(field("Name").value).toBe("Dawn");
  });

  it("keeps the id of a theme it edits", async ({ expect }) => {
    const { themes, closed } = await mount({ edit: DUSK.id });
    type("Name", "Dawn");
    press("Save and use");

    await waitFor(() => expect(closed()).toBe(1));
    expect(themes.saved).toEqual([{ ...DUSK, name: "Dawn" }]);
  });

  it("deletes only once confirmed", async ({ expect }) => {
    const { themes, closed } = await mount({ edit: DUSK.id });
    press("Delete");
    const refuse = await screen.findByRole("alertdialog");
    fireEvent.click(within(refuse).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(themes.deleted).toEqual([]);

    press("Delete");
    const accept = await screen.findByRole("alertdialog");
    fireEvent.click(within(accept).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(closed()).toBe(1));
    expect(themes.deleted).toEqual([DUSK.id]);
  });

  for (const [answer, message] of [
    ["nameTaken", /already have a theme with this name/],
    ["limit", /You can have 10 custom themes/],
  ] as const) {
    it(`says why on "${answer}", and loses nothing typed`, async ({
      expect,
    }) => {
      const { themes, closed } = await mount();
      themes.answer = answer;
      type("Name", "Dusk");
      type("Primary", "#aa3355");
      press("Save and use");

      await screen.findByText(message);
      expect(closed()).toBe(0);
      expect(field("Name").value).toBe("Dusk");
      expect(field("Primary").value).toBe("#aa3355");
    });
  }

  it("stays open with everything typed when the save fails", async ({
    expect,
  }) => {
    const { themes, closed } = await mount();
    const failures: string[] = [];
    alepha!.events.on("react:action:error", ({ error, handled }) => {
      if (!handled) failures.push(error.message);
    });
    themes.answer = new TypeError("Failed to fetch");
    type("Primary", "#aa3355");
    press("Save and use");

    // What the layout's `ActionErrorToaster` shows.
    await waitFor(() => expect(failures).toEqual(["Failed to fetch"]));
    expect(closed()).toBe(0);
    expect(field("Primary").value).toBe("#aa3355");
  });

  it("speaks French", async ({ expect }) => {
    await mount({ lang: "fr" });
    expect(screen.getByText("Nouveau thème personnalisé")).toBeDefined();
    expect(field("Principale")).toBeDefined();
    expect(field("Nom").value).toBe("Mon thème");
  });
});
