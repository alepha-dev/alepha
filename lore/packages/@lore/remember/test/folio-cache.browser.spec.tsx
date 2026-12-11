import { projectFixture, virtualClientFake } from "@lore/core/testing";
import { currentProjectAtom } from "@lore/core/web";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaReact, QueryCache } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { afterEach, describe, it } from "vitest";

import type { FolioResource } from "../src/api/schemas/folioResourceSchema.ts";
import { KnowledgeRouter } from "../src/web/app/KnowledgeRouter.ts";

class FakeFolioLinkProvider extends LinkProvider {
  public getByShortIdCalls = 0;

  override client(): any {
    return virtualClientFake({
      getByShortId: async () => {
        this.getByShortIdCalls += 1;
        return {
          id: "f1",
          shortId: 53,
          projectId: 1,
          title: "Architecture",
          summary: "Overview",
          content: "Body",
          type: "text",
          pinned: false,
          protected: false,
          createdAt: "2026-11-01T00:00:00.000Z",
          updatedAt: "2026-11-01T00:00:00.000Z",
          metadata: {
            links: [],
            backlinks: [],
            path: [],
            attachments: [],
            revisionCount: 1,
          },
        } as unknown as FolioResource;
      },
      getAllByProject: async () => [],
      listDirectories: async () => [],
    });
  }
}

describe("KnowledgeRouter folio cache", () => {
  let alepha: Alepha | undefined;

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  it("serves a revisited folio from QueryCache without re-fetching in the route loader (#Q4966)", async ({
    expect,
  }) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeFolioLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n);
    const router = alepha.inject(KnowledgeRouter);
    const provider = alepha.inject(FakeFolioLinkProvider);
    await alepha.start();

    const project = projectFixture({ id: 1, slug: "acme" });
    alepha.store.set(currentProjectAtom, project);

    const loader = router.projectFoliosFolio.options.loader as (ctx: {
      params: { shortId: number };
    }) => Promise<{ folio: FolioResource }>;

    const first = await loader({ params: { shortId: 53 } });
    expect(first.folio.title).toBe("Architecture");
    expect(provider.getByShortIdCalls).toBe(1);

    // Revisit serves directly from QueryCache without hitting the server again.
    const second = await loader({ params: { shortId: 53 } });
    expect(second.folio.title).toBe("Architecture");
    expect(provider.getByShortIdCalls).toBe(1);

    // Invalidating the prefix forces the next visit to fetch fresh data.
    alepha.inject(QueryCache).invalidate(["folio", project.id]);
    const third = await loader({ params: { shortId: 53 } });
    expect(third.folio.title).toBe("Architecture");
    expect(provider.getByShortIdCalls).toBe(2);
  });
});
