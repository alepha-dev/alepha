import { DialogProvider } from "@alepha/ui";
import { I18n } from "@lore/core/web";
import { render, screen } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { $page, AlephaReactRouter } from "alepha/react/router";
import { afterEach, describe, expect, it } from "vitest";

import { projectDirectoriesAtom } from "../../../../atoms/projectDirectoriesAtom.ts";
import { userFoliosAtom } from "../../../../atoms/userFoliosAtom.ts";
import { RememberI18n } from "../../../../services/RememberI18n.ts";
import FolioPhoneDirectory from "./FolioPhoneDirectory.tsx";

const ARTICLES = "11111111-1111-4111-8111-111111111111";
const DRAFTS = "22222222-2222-4222-8222-222222222222";

class Routes {
  folio = $page({
    name: "projectFoliosFolio",
    path: "/:projectSlug/folios/:shortId",
    component: () => null,
  });
  folios = $page({
    name: "projectFolios",
    path: "/:projectSlug/folios",
    component: () => null,
  });
}

const folioOf = (shortId: number, title: string, directoryId?: string) => ({
  id: `4444444${shortId}-4444-4444-8444-444444444444`,
  shortId,
  projectId: 1,
  title,
  summary: "",
  directoryId,
  pinned: false,
  type: "text" as const,
  protected: false,
  createdAt: "2026-09-04T10:00:00.000Z",
  updatedAt: "2026-09-04T10:00:00.000Z",
});

/**
 * A directory on a phone reads the tree's two atoms, so seeding them is the
 * whole fixture.
 */
describe("FolioPhoneDirectory", () => {
  let alepha: Alepha | undefined;

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (directoryShortId: number) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(Routes);
    alepha.inject(I18n);
    alepha.inject(RememberI18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(projectDirectoriesAtom, [
      { id: ARTICLES, shortId: 1, name: "articles" },
      { id: DRAFTS, shortId: 2, name: "drafts", parentId: ARTICLES },
    ]);
    alepha.store.set(userFoliosAtom, [
      folioOf(8, "cloudflare", ARTICLES),
      folioOf(9, "notes"),
    ]);
    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <FolioPhoneDirectory
            projectSlug="acme"
            directoryShortId={directoryShortId}
          />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
  };

  const back = () =>
    screen.getByRole("link", { name: "Back" }).getAttribute("href");

  it("lists what it holds, and leads back to the root", async () => {
    await mount(1);
    expect(screen.getByRole("heading", { name: "articles" })).toBeTruthy();
    expect(screen.getAllByRole("listitem").map((it) => it.textContent)).toEqual(
      ["drafts0", "cloudflare#F8"],
    );
    expect(back()).toBe("/acme/folios");
  });

  it("leads back to its parent, and says when it is empty", async () => {
    await mount(2);
    expect(back()).toBe("/acme/folios?dir=1");
    expect(screen.queryAllByRole("listitem")).toEqual([]);
    expect(screen.getByText("This directory is empty.")).toBeTruthy();
  });

  it("offers nothing to create to a reader, but the path to copy", async () => {
    await mount(1);
    expect(screen.queryByRole("button", { name: "New" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "Copy the path for an agent" }),
    ).toBeTruthy();
  });
});
