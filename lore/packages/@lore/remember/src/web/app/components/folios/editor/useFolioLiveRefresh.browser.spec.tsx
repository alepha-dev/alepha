import { virtualClientFake } from "@lore/core/testing";
import { MemberFeedHub } from "@lore/core/web";
import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { afterEach, describe, it } from "vitest";

import type { FolioChangedFrame } from "../../../../../api/schemas/folioChangedFrame.ts";
import type { FolioResource as Folio } from "../../../../../api/schemas/folioResourceSchema.ts";
import { useFolioDraft } from "./useFolioDraft.ts";
import { useFolioLiveRefresh } from "./useFolioLiveRefresh.ts";

const opened: Folio = {
  id: "11111111-1111-1111-1111-111111111111",
  shortId: 1,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  version: 0,
  projectId: 1,
  title: "Notes",
  type: "text",
  protected: false,
  content: "before",
  pinned: false,
  summary: "",
};

/**
 * The server's folio, which a spec moves on as an agent would.
 */
class FakeServer extends LinkProvider {
  public folio: Folio = opened;
  public reads = 0;

  override client(): any {
    return virtualClientFake({
      getByShortId: async () => {
        this.reads += 1;
        return this.folio;
      },
    });
  }
}

describe("useFolioLiveRefresh", () => {
  let alepha: Alepha | undefined;

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  const Page = () => {
    const draft = useFolioDraft(opened);
    useFolioLiveRefresh({
      folio: opened,
      cached: false,
      draft,
      saving: false,
      isProtected: false,
      apply: (folio) => {
        draft.form.input.content.set(folio.content);
        draft.markSaved(folio.updatedAt, {
          title: folio.title,
          summary: folio.summary,
          content: folio.content,
        });
      },
    });
    return (
      <>
        <textarea
          data-testid="content"
          value={draft.values.content}
          onChange={(event) => draft.form.input.content.set(event.target.value)}
        />
        <button
          type="button"
          data-testid="save"
          onClick={() =>
            draft.markSaved("2026-01-03T00:00:00.000Z", draft.getLiveValues())
          }
        />
      </>
    );
  };

  const open = async () => {
    const app = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeServer })
      .with(AlephaReact)
      .with(AlephaReactRouter);
    alepha = app;
    const hub = app.inject(MemberFeedHub);
    const server = app.inject(LinkProvider) as FakeServer;
    await app.start();
    const view = render(
      <AlephaContext.Provider value={app}>
        <Page />
      </AlephaContext.Provider>,
    );
    const field = view.getByTestId("content") as HTMLTextAreaElement;
    const push = (frame: Partial<FolioChangedFrame> = {}) =>
      act(async () => {
        hub.publish({
          kind: "folio.changed",
          data: {
            projectId: 1,
            folioId: opened.id,
            updatedAt: server.folio.updatedAt,
            ...frame,
          },
        });
      });
    return { view, server, field, push, hub };
  };

  const settle = () =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    });

  const byAgent: Folio = {
    ...opened,
    content: "after",
    updatedAt: "2026-01-02T00:00:00.000Z",
  };

  it("shows a change made elsewhere, with no reload", async ({ expect }) => {
    const { server, field, push } = await open();
    server.folio = byAgent;
    await push();
    await waitFor(() => expect(field.value).toBe("after"));
  });

  it("keeps the text being typed, and lets its save win", async ({
    expect,
  }) => {
    const { view, server, field, push } = await open();
    fireEvent.change(field, { target: { value: "mine" } });
    server.folio = byAgent;
    await push();
    await settle();
    expect(field.value).toBe("mine");
    expect(server.reads).toBe(0);

    // The save is the last write: nothing older is read back over it.
    fireEvent.click(view.getByTestId("save"));
    await settle();
    expect(field.value).toBe("mine");
    expect(server.reads).toBe(0);
  });

  it("reads once for a burst, and nothing for another folio or its own save", async ({
    expect,
  }) => {
    const { server, push } = await open();
    await push({ folioId: "22222222-2222-2222-2222-222222222222" });
    await push({ updatedAt: opened.updatedAt });
    await settle();
    expect(server.reads).toBe(0);

    server.folio = byAgent;
    await push();
    await push();
    await push();
    await settle();
    expect(server.reads).toBe(1);
  });

  it("reads again when the socket comes back", async ({ expect }) => {
    const { server, field, hub } = await open();
    server.folio = byAgent;
    await act(async () => hub.resync());
    await waitFor(() => expect(field.value).toBe("after"));
  });
});
