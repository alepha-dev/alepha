import { DialogProvider, Toaster } from "@alepha/ui";
import { ActionErrorToaster } from "@alepha/ui/shell";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import { projectFixture } from "../../../../../testing/projectFixture.ts";
import { currentProjectAtom } from "../../../atoms/currentProjectAtom.ts";
import { BrowserDownload } from "../../../services/BrowserDownload.ts";
import { I18n } from "../../../services/I18n.ts";
import ProjectExportCard from "./ProjectExportCard.tsx";

/**
 * Answers the export actions: started pending, built on the first read,
 * and a file to download. Records what each call was given.
 */
class FakeLinkProvider extends LinkProvider {
  calls: Array<{ name: string; args: any }> = [];
  failWith?: string;

  // matches the real client's own loose virtual-action shape
  override client(): any {
    const ready = {
      id: "e1",
      status: "ready",
      kinds: ["quests"],
      filename: "acme-2026-12-09.zip",
      manifest: { counts: { quests: 1, epics: 0, folios: 0, attachments: 0 } },
    };
    const answers: Record<string, (args: any) => unknown> = {
      startProjectExport: () => ({ ...ready, status: "pending" }),
      getProjectExport: () =>
        this.failWith
          ? { ...ready, status: "failed", error: this.failWith }
          : ready,
      downloadProjectExport: () =>
        new Blob(["zip"], { type: "application/zip" }),
    };
    return new Proxy({} as Record<string, unknown>, {
      get: (_target, name: string) =>
        Object.assign(
          async (args: any) => {
            this.calls.push({ name, args });
            return answers[name]?.(args) ?? {};
          },
          { can: () => true },
        ),
    });
  }
}

/**
 * Keeps what would have been downloaded.
 */
class MemoryBrowserDownload extends BrowserDownload {
  saved: string[] = [];

  override save(_blob: Blob, filename: string): void {
    this.saved.push(filename);
  }
}

/**
 * The Settings Data card (#E198): its Export button and dialog (#Q4889),
 * the kinds offered by the project's capabilities, each in its own format,
 * the download once the job is done, and a failed build said by the root
 * toaster.
 */
describe("ProjectExportCard", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (project = projectFixture()) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with({ provide: BrowserDownload, use: MemoryBrowserDownload })
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n);
    alepha.inject(I18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(currentProjectAtom, project as never);
    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <Toaster visibleToasts={20} />
          <ActionErrorToaster />
          <ProjectExportCard />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
    return {
      fake: alepha.inject(FakeLinkProvider),
      saved: alepha.inject(MemoryBrowserDownload).saved,
    };
  };

  const openDialog = async () => {
    fireEvent.click(await screen.findByTestId("project-export-open"));
    return await screen.findByTestId("project-export-dialog");
  };

  /**
   * The kinds field is a `Control` multi-select (#P2641): its trigger is the
   * dialog's one button with `role="combobox"`, and each kind is an option in
   * its popup.
   */
  const kindsTrigger = () =>
    screen.getAllByRole("combobox").find((el) => el.tagName === "BUTTON")!;
  const openKinds = async () => {
    fireEvent.keyDown(kindsTrigger(), { key: "ArrowDown" });
    await screen.findAllByRole("option");
  };
  const kindNames = () =>
    screen.getAllByRole("option").map((el) => el.textContent?.trim());
  const kindOption = (name: string) =>
    screen.getByRole("option", {
      name: new RegExp(name.replace(/[()]/g, "\\$&")),
    });

  it("shows an Export button that opens the form in a dialog, with no Format or Quest status field (#Q4889)", async ({
    expect,
  }) => {
    await mount();

    expect(screen.queryByTestId("project-export-dialog")).toBeNull();
    expect(screen.queryByTestId("project-export-start")).toBeNull();
    const dialog = await openDialog();
    expect(dialog.textContent).toContain("Updated since");
    expect(dialog.textContent).not.toContain("Format");
    expect(dialog.textContent).not.toContain("Quest status");
    expect(screen.queryByRole("radio", { name: "CSV" })).toBeNull();
    // A multi-select, not a list of checkboxes (#P2641).
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(kindsTrigger().tagName).toBe("BUTTON");
    // Every kind offered starts picked.
    await openKinds();
    for (const name of ["Quests (CSV)", "Epics (CSV)", "Folios (Markdown)"]) {
      expect(kindOption(name).getAttribute("aria-selected")).toBe("true");
    }
  });

  it("offers each kind its capability allows", async ({ expect }) => {
    await mount(projectFixture({ capabilities: ["remember"] }));
    await openDialog();
    await openKinds();

    expect(kindNames()).toEqual(["Folios (Markdown)"]);
  });

  it("offers only the kinds the reader's rank may read", async ({ expect }) => {
    await mount(
      projectFixture({
        permissions: ["project:read", "quest:read", "epic:read"],
      }),
    );
    await openDialog();
    await openKinds();

    expect(kindNames()).toContain("Quests (CSV)");
    expect(kindNames()).not.toContain("Folios (Markdown)");
  });

  it("exports the picked kinds each in its own format, then downloads the file, closes and offers it again", async ({
    expect,
  }) => {
    const { fake, saved } = await mount();
    await openDialog();

    await openKinds();
    fireEvent.click(kindOption("Epics (CSV)"));
    await waitFor(() =>
      expect(kindOption("Epics (CSV)").getAttribute("aria-selected")).toBe(
        "false",
      ),
    );
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });
    fireEvent.click(screen.getByTestId("project-export-start"));

    await waitFor(() => expect(saved).toEqual(["acme-2026-12-09.zip"]), {
      timeout: 4_000,
    });
    const start = fake.calls.find((it) => it.name === "startProjectExport");
    expect(start?.args.body).toEqual({
      kinds: ["quests", "folios"],
      format: "native",
    });
    expect(fake.calls.some((it) => it.name === "downloadProjectExport")).toBe(
      true,
    );
    await waitFor(() =>
      expect(screen.queryByTestId("project-export-dialog")).toBeNull(),
    );
    expect(
      (await screen.findByTestId("project-export-again")).textContent,
    ).toContain("acme-2026-12-09.zip");
  });

  it("refuses to export nothing", async ({ expect }) => {
    await mount(projectFixture({ capabilities: ["remember"] }));
    await openDialog();

    await openKinds();
    fireEvent.click(kindOption("Folios (Markdown)"));
    await waitFor(() =>
      expect(
        (screen.getByTestId("project-export-start") as HTMLButtonElement)
          .disabled,
      ).toBe(true),
    );
  });

  it("says why a build failed, downloads nothing, and keeps the dialog", async ({
    expect,
  }) => {
    const { fake, saved } = await mount();
    fake.failWith = "The export failed (spec)";
    await openDialog();

    fireEvent.click(screen.getByTestId("project-export-start"));

    expect(
      await screen.findByText("The export failed (spec)", undefined, {
        timeout: 4_000,
      }),
    ).toBeDefined();
    expect(saved).toEqual([]);
    expect(screen.getByTestId("project-export-dialog")).toBeDefined();
  });
});
