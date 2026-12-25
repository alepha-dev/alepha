import { ElementReferenceRegistry, I18n, LoreViewer } from "@lore/core/web";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { Alepha, RuntimeViolationRecorder, z } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { AlephaReactRouter, ReactRuntimeRules } from "alepha/react/router";
import { HttpClient, MemoryHttpClient } from "alepha/server";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import { useFolioReferences } from "./useFolioReferences.ts";

describe("useFolioReferences coalescing (#Q5625)", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  let alepha: Alepha | undefined;

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  const boot = async (latencyMs = 0) => {
    const calls: Array<{ projectId: number; shortIds?: string }> = [];

    class HttpBackedLinkProvider extends LinkProvider {
      protected readonly http = this.alepha.inject(HttpClient);

      override client(): any {
        return {
          listFolioRefs: async (config: {
            params: { projectId: number };
            query: { shortIds: string };
          }) => {
            calls.push({
              projectId: config.params.projectId,
              shortIds: config.query.shortIds,
            });
            const res = await this.http.fetchAction({
              host: "http://localhost",
              action: {
                method: "GET",
                path: "/api/projects/:projectId/folios/refs",
                schema: {
                  response: z.array(
                    z.object({
                      shortId: z.integer(),
                      title: z.string(),
                    }),
                  ),
                },
              },
              config: {
                params: { projectId: String(config.params.projectId) },
                query: config.query,
              },
            });
            return res.data;
          },
          tree: async () => [],
          listAttachments: async () => [],
        };
      }
    }

    alepha = Alepha.create({ env: { LOG_LEVEL: "error" } })
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: HttpClient, use: MemoryHttpClient })
      .with({ provide: LinkProvider, use: HttpBackedLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);

    const http = alepha.inject(HttpClient) as MemoryHttpClient;
    http.on(
      "GET",
      "http://localhost/api/projects/:projectId/folios/refs",
      async (req) => {
        await new Promise((resolve) => setTimeout(resolve, latencyMs));
        const url = new URL(req.url);
        const ids = (url.searchParams.get("shortIds") ?? "")
          .split(",")
          .filter(Boolean)
          .map(Number);
        return ids.map((n) => ({ shortId: n, title: `Folio ${n}` }));
      },
    );

    alepha.inject(I18n);
    alepha.inject(ReactRuntimeRules);
    const recorder = alepha.inject(RuntimeViolationRecorder);

    alepha.inject(ElementReferenceRegistry).register({
      kind: "folio",
      order: 5,
      brokenKey: "folio.notFound",
      href: (slug, ref) => `/${slug}/folios/${ref.number}`,
      match: () => undefined,
      preview: () => null,
      useReferences: useFolioReferences,
    });

    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");

    return { alepha, calls, recorder };
  };

  it("coalesces 8 concurrent LoreViewer folio ref lookups into one listFolioRefs call with zero ui.repeated-action violations", async ({
    expect,
  }) => {
    const { alepha: app, calls, recorder } = await boot();

    const ids = [1, 2, 3, 4, 5, 6, 7, 8];
    render(
      <AlephaContext.Provider value={app}>
        <div>
          {ids.map((n) => (
            <LoreViewer
              key={n}
              element={{
                kind: "chat",
                projectId: 1,
                projectSlug: "acme",
                id: `msg-${n}`,
              }}
              content={`Read [[#F${n}]]`}
            />
          ))}
        </div>
      </AlephaContext.Provider>,
    );

    await waitFor(() => {
      for (const n of ids) {
        expect(screen.getByText(`Folio ${n}`)).toBeTruthy();
      }
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({
      projectId: 1,
      shortIds: "1,2,3,4,5,6,7,8",
    });
    expect(recorder.of("ui.repeated-action")).toHaveLength(0);
  });

  it("groups the references an answer reveals one after the other (#Q6356)", async ({
    expect,
  }) => {
    const { alepha: app, calls, recorder } = await boot(250);
    const show = (count: number) => (
      <AlephaContext.Provider value={app}>
        <LoreViewer
          element={{
            kind: "chat",
            projectId: 1,
            projectSlug: "acme",
            id: "msg-1",
          }}
          content={Array.from(
            { length: count },
            (_, index) => `- read [[#F${index + 1}]]`,
          ).join("\n")}
        />
      </AlephaContext.Provider>
    );

    const view = render(show(1));
    let shownBeforeTheEnd = 0;
    for (let count = 2; count <= 10; count++) {
      await act(() => new Promise((resolve) => setTimeout(resolve, 200)));
      shownBeforeTheEnd = screen.queryAllByText(/^Folio \d+$/).length;
      view.rerender(show(count));
    }
    await waitFor(
      () => {
        expect(screen.getAllByText(/^Folio \d+$/)).toHaveLength(10);
      },
      { timeout: 5000 },
    );

    expect(calls[0].shortIds).toBe("1");
    expect(recorder.of("ui.repeated-action")).toHaveLength(0);
    expect(shownBeforeTheEnd).toBeGreaterThan(1);
  });
});
