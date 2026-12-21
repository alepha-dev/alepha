import { virtualClientFake } from "@lore/core/testing";
import type { ElementRef } from "@lore/core/web";
import { renderHook } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { LinkProvider } from "alepha/server/links";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { userFoliosAtom } from "../../atoms/userFoliosAtom.ts";
import { useFolioElementImageUpload } from "./useFolioElementImageUpload.ts";

const TEXT = "11111111-1111-4111-8111-111111111111";
const DIRECTORY = "22222222-2222-4222-8222-222222222222";
const FILE = "33333333-3333-4333-8333-333333333333";

const row = (id: string, shortId: number, directoryId?: string) => ({
  id,
  shortId,
  projectId: 1,
  title: "x",
  summary: "",
  type: "text" as const,
  pinned: false,
  protected: false,
  directoryId,
  createdAt: "2026-12-22T10:00:00.000Z",
  updatedAt: "2026-12-22T10:00:00.000Z",
});

class FakeLinkProvider extends LinkProvider {
  bodies: unknown[] = [];

  override client(): any {
    return virtualClientFake({
      create: async (input: any) => {
        this.bodies.push(input.body);
        return {
          ...row("44444444-4444-4444-8444-444444444444", 31, DIRECTORY),
          type: "file",
          title: input.body.title,
        };
      },
    });
  }
}

describe("an image dropped in a text", () => {
  let alepha: Alepha | undefined;

  afterEach(async () => {
    vi.unstubAllGlobals();
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (element: ElementRef, enabled = true) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ id: FILE })),
    );
    const app = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactI18n);
    alepha = app;
    await app.start();
    app.store.set(userFoliosAtom, [row(TEXT, 26, DIRECTORY)]);
    const { result } = renderHook(
      () => useFolioElementImageUpload(element, enabled),
      {
        wrapper: (props: { children: ReactNode }) => (
          <AlephaContext.Provider value={app}>
            {props.children}
          </AlephaContext.Provider>
        ),
      },
    );
    return { app, handler: result.current };
  };

  const text: ElementRef = {
    kind: "folio",
    projectId: 1,
    projectSlug: "alepha",
    id: TEXT,
  };

  it("becomes a file folio beside the text, embedded by its number", async () => {
    const { app, handler } = await mount(text);

    const result = await handler!(
      new File(["png"], "graph.png", { type: "image/png" }),
    );

    expect(result).toEqual({ markdown: "![[#F31]]" });
    expect(app.inject(FakeLinkProvider).bodies).toEqual([
      {
        projectId: 1,
        title: "graph.png",
        type: "file",
        fileId: FILE,
        directoryId: DIRECTORY,
      },
    ]);
    // Known with its file at once, so the embed shows without a read.
    expect(app.store.get(userFoliosAtom)?.[0]).toMatchObject({
      shortId: 31,
      file: { id: FILE, name: "graph.png", mimeType: "image/png" },
    });
  });

  it("is refused in a protected folio and in one that is not created yet", async () => {
    expect((await mount(text, false)).handler).toBeUndefined();
    await alepha?.stop();
    expect((await mount({ ...text, id: undefined })).handler).toBeUndefined();
  });
});
