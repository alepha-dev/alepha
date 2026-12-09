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
 * The Settings Data card (#E198): the kinds offered by the project's
 * capabilities, the format and filters sent to the export, the download
 * once the job is done, and a failed build said by the root toaster.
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

  it("offers each kind its capability allows", async ({ expect }) => {
    await mount(projectFixture({ capabilities: ["remember"] }));

    expect(
      await screen.findByRole("checkbox", { name: "Folios" }),
    ).toBeDefined();
    expect(screen.queryByRole("checkbox", { name: "Quests" })).toBeNull();
    expect(screen.queryByRole("checkbox", { name: "Epics" })).toBeNull();
  });

  it("offers only the kinds the reader's rank may read", async ({ expect }) => {
    await mount(
      projectFixture({
        permissions: ["project:read", "quest:read", "epic:read"],
      }),
    );

    expect(
      await screen.findByRole("checkbox", { name: "Quests" }),
    ).toBeDefined();
    expect(screen.queryByRole("checkbox", { name: "Folios" })).toBeNull();
  });

  it("exports the ticked kinds, then downloads the file and offers it again", async ({
    expect,
  }) => {
    const { fake, saved } = await mount();

    fireEvent.click(await screen.findByRole("checkbox", { name: "Epics" }));
    fireEvent.click(screen.getByTestId("project-export-start"));

    await waitFor(() => expect(saved).toEqual(["acme-2026-12-09.zip"]), {
      timeout: 4_000,
    });
    const start = fake.calls.find((it) => it.name === "startProjectExport");
    expect(start?.args.body).toEqual({
      kinds: ["quests", "folios"],
      format: "md",
      filters: {},
    });
    expect(fake.calls.some((it) => it.name === "downloadProjectExport")).toBe(
      true,
    );
    expect(
      (await screen.findByTestId("project-export-again")).textContent,
    ).toContain("acme-2026-12-09.zip");
  });

  it("sends the quests alone as CSV", async ({ expect }) => {
    const { fake, saved } = await mount();

    fireEvent.click(await screen.findByRole("radio", { name: "CSV" }));
    expect(
      screen
        .getByRole("checkbox", { name: "Folios" })
        .getAttribute("data-disabled"),
    ).not.toBeNull();
    fireEvent.click(screen.getByTestId("project-export-start"));

    await waitFor(() => expect(saved).toEqual(["acme-2026-12-09.zip"]), {
      timeout: 4_000,
    });
    expect(
      fake.calls.find((it) => it.name === "startProjectExport")?.args.body,
    ).toEqual({ kinds: ["quests"], format: "csv", filters: {} });
  });

  it("says why a build failed, and downloads nothing", async ({ expect }) => {
    const { fake, saved } = await mount();
    fake.failWith = "The export failed (spec)";

    fireEvent.click(await screen.findByTestId("project-export-start"));

    expect(
      await screen.findByText("The export failed (spec)", undefined, {
        timeout: 4_000,
      }),
    ).toBeDefined();
    expect(saved).toEqual([]);
  });
});
