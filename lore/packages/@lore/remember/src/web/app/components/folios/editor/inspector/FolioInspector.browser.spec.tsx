import { DialogProvider } from "@alepha/ui";
import { virtualClientFake } from "@lore/core/testing";
import { I18n, MemberFeedHub } from "@lore/core/web";
import { cleanup, render, screen } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import type { FolioResource } from "../../../../../../api/schemas/folioResourceSchema.ts";
import type { HydratedFolioAttachment } from "../../../../../../api/schemas/hydratedFolioAttachmentSchema.ts";
import { currentFolioAttachmentsAtom } from "../../../../atoms/currentFolioAttachmentsAtom.ts";
import { RememberI18n } from "../../../../services/RememberI18n.ts";
import FolioInspector, { type FolioInspectorTab } from "./FolioInspector.tsx";

const FOLIO = "11111111-1111-4111-8111-111111111111";

const attachment = (name: string, mimeType: string) =>
  ({
    id: "22222222-2222-4222-8222-222222222222",
    shortId: 1,
    projectId: 1,
    folioId: FOLIO,
    name,
    mimeType,
    size: 412 * 1024,
    createdAt: "2026-12-19T10:00:00.000Z",
    updatedAt: "2026-12-19T10:00:00.000Z",
    addedBy: {
      userId: "33333333-3333-4333-8333-333333333333",
      name: "Ada",
    },
  }) satisfies HydratedFolioAttachment;

const folioOf = (
  type: FolioResource["type"],
  metadata?: FolioResource["metadata"],
) =>
  ({
    id: FOLIO,
    shortId: 31,
    version: 0,
    projectId: 1,
    title: "graph.png",
    summary: "",
    content: "",
    searchText: "",
    type,
    pinned: false,
    protected: false,
    createdAt: "2026-12-19T10:00:00.000Z",
    updatedAt: "2026-12-19T10:00:00.000Z",
    metadata,
  }) as FolioResource;

class FakeLinkProvider extends LinkProvider {
  override client(): any {
    return virtualClientFake({ listHistory: async () => [] });
  }
}

/**
 * What the right panel says of each kind of folio (#Q5962): a text's outline,
 * a file's facts, and the files a text held before they were folios.
 */
describe("the folio inspector", () => {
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
    folio: FolioResource,
    tab: FolioInspectorTab,
    attachments: HydratedFolioAttachment[] = [],
  ) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(I18n);
    alepha.inject(RememberI18n);
    alepha.inject(MemberFeedHub);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(currentFolioAttachmentsAtom, attachments);
    return render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <FolioInspector
            folio={folio}
            content=""
            tab={tab}
            onTabChange={() => {}}
            onCollapse={() => {}}
            onReverted={async () => {}}
            contentElement={null}
          />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
  };

  const tabs = () => screen.getAllByRole("radio").map((tab) => tab.textContent);

  it("opens a file on Info: its type, size, path and who added it", async () => {
    await mount(
      folioOf("file", {
        file: attachment("graph.png", "image/png"),
        path: [{ shortId: 1, name: "articles" }],
      } as FolioResource["metadata"]),
      "outline",
    );

    expect(tabs()).toEqual(["Info", "History", "Links"]);
    expect(screen.getByText("image/png")).toBeTruthy();
    expect(screen.getByText("412 KB")).toBeTruthy();
    expect(screen.getByText("articles/graph.png")).toBeTruthy();
    expect(screen.getByText(/^Ada, /)).toBeTruthy();
  });

  it("has no Files tab for a text, and lists the files it holds under Links", async () => {
    const { container } = await mount(folioOf("text"), "links", [
      attachment("schema.png", "image/png"),
    ]);

    expect(tabs()).toEqual(["Outline", "History", "Links"]);
    expect(screen.getByText("schema.png")).toBeTruthy();
    expect(
      container.querySelector(
        'img[src="/api/files/22222222-2222-4222-8222-222222222222"]',
      ),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Copy markdown reference" }),
    ).toBeTruthy();
    // Nothing is added to them: a new file goes in the tree.
    expect(container.querySelector('input[type="file"]')).toBeNull();
  });

  it("says nothing of files for a text that holds none", async () => {
    await mount(folioOf("text"), "links");

    expect(screen.queryByText("Files")).toBeNull();
  });
});
