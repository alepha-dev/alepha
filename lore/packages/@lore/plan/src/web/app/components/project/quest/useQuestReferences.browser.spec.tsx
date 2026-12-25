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

import { useQuestReferences } from "./useQuestReferences.ts";

describe("useQuestReferences coalescing (#Q5625)", () => {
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
          listQuestRefs: async (config: {
            params: { projectId: number };
            query?: { shortIds?: string };
          }) => {
            calls.push({
              projectId: config.params.projectId,
              shortIds: config.query?.shortIds,
            });
            const res = await this.http.fetchAction({
              host: "http://localhost",
              action: {
                method: "GET",
                path: "/api/projects/:projectId/quests/refs",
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
                ...(config.query ? { query: config.query } : {}),
              },
            });
            return res.data;
          },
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
      "http://localhost/api/projects/:projectId/quests/refs",
      async (req) => {
        await new Promise((resolve) => setTimeout(resolve, latencyMs));
        const url = new URL(req.url);
        const shortIdsParam = url.searchParams.get("shortIds");
        const ids = shortIdsParam
          ? shortIdsParam.split(",").map(Number)
          : [1, 2, 3];
        return ids.map((n) => ({ shortId: n, title: `Quest ${n}` }));
      },
    );

    alepha.inject(I18n);
    alepha.inject(ReactRuntimeRules);
    const recorder = alepha.inject(RuntimeViolationRecorder);

    alepha.inject(ElementReferenceRegistry).register({
      kind: "quest",
      order: 10,
      brokenKey: "quest.notFound",
      href: (slug, ref) => `/${slug}/quests/${ref.number}`,
      match: () => undefined,
      preview: () => null,
      useReferences: useQuestReferences,
    });

    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");

    return { alepha, calls, recorder };
  };

  it("coalesces 10 concurrent LoreViewer quest ref lookups into one listQuestRefs call with zero ui.repeated-action violations", async ({
    expect,
  }) => {
    const { alepha: app, calls, recorder } = await boot();

    const ids = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    const view = render(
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
              content={`See [[#Q${n}]] for details`}
            />
          ))}
        </div>
      </AlephaContext.Provider>,
    );

    await waitFor(() => {
      for (const n of ids) {
        expect(screen.getByText(`Quest ${n}`)).toBeTruthy();
      }
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({
      projectId: 1,
      shortIds: "1,2,3,4,5,6,7,8,9,10",
    });
    expect(recorder.of("ui.repeated-action")).toHaveLength(0);

    // Mounting another viewer referencing an already-cached quest makes no
    // additional request, and adding a new quest fetches only the uncached ID.
    view.rerender(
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
              content={`See [[#Q${n}]] for details`}
            />
          ))}
          <LoreViewer
            element={{
              kind: "chat",
              projectId: 1,
              projectSlug: "acme",
              id: "msg-cached",
            }}
            content="Already seen [[#Q3]]"
          />
          <LoreViewer
            element={{
              kind: "chat",
              projectId: 1,
              projectSlug: "acme",
              id: "msg-new",
            }}
            content="Mix [[#Q3]] and [[#Q11]]"
          />
        </div>
      </AlephaContext.Provider>,
    );

    await waitFor(() => {
      expect(screen.getByText("Quest 11")).toBeTruthy();
    });

    expect(calls).toHaveLength(2);
    expect(calls[1]).toEqual({
      projectId: 1,
      shortIds: "11",
    });
    expect(recorder.of("ui.repeated-action")).toHaveLength(0);
  });

  it("groups the references an answer reveals one after the other, and shows the titles as they come (#Q6356)", async ({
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
            (_, index) => `- see [[#Q${index + 1}]]`,
          ).join("\n")}
        />
      </AlephaContext.Provider>
    );

    const view = render(show(1));
    let shownBeforeTheEnd = 0;
    for (let count = 2; count <= 10; count++) {
      await act(() => new Promise((resolve) => setTimeout(resolve, 200)));
      shownBeforeTheEnd = screen.queryAllByText(/^Quest \d+$/).length;
      view.rerender(show(count));
    }
    await waitFor(
      () => {
        expect(screen.getAllByText(/^Quest \d+$/)).toHaveLength(10);
      },
      { timeout: 5000 },
    );

    // One at once, then one every half second at most.
    expect(calls[0].shortIds).toBe("1");
    expect(
      calls.flatMap((call) => call.shortIds?.split(",").map(Number)),
    ).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(recorder.of("ui.repeated-action")).toHaveLength(0);
    // The titles do not wait for the last reference.
    expect(shownBeforeTheEnd).toBeGreaterThan(1);
  });

  it("keeps picker suggestions and keepPreviousData intact when editing a single element", async ({
    expect,
  }) => {
    const { alepha: app, calls } = await boot();

    const Probe = (props: { content: string; picker: boolean }) => {
      const result = useQuestReferences(
        { kind: "quest", projectId: 1, projectSlug: "acme", id: "q1" },
        props.content,
        props.picker,
      );
      return (
        <div>
          <span data-testid="suggestions">
            {result.suggestions?.map((s) => s.token).join(",")}
          </span>
          <span data-testid="refs">
            {result.refs.map((r) => `${r.number}:${r.title}`).join(",")}
          </span>
        </div>
      );
    };

    const view = render(
      <AlephaContext.Provider value={app}>
        <Probe content="Links [[#Q42]]" picker />
      </AlephaContext.Provider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("suggestions").textContent).toBe("#Q1,#Q2,#Q3");
      expect(screen.getByTestId("refs").textContent).toContain("42:Quest 42");
    });

    // Adding a second ref beside #Q42 keeps #Q42 visible (keepPreviousData)
    // and only fetches the newly added #Q43.
    view.rerender(
      <AlephaContext.Provider value={app}>
        <Probe content="Links [[#Q42]] and [[#Q43]]" picker />
      </AlephaContext.Provider>,
    );

    expect(screen.getByTestId("refs").textContent).toContain("42:Quest 42");

    await waitFor(() => {
      expect(screen.getByTestId("refs").textContent).toContain("43:Quest 43");
    });

    const refCalls = calls.filter((c) => c.shortIds !== undefined);
    expect(refCalls).toEqual([
      { projectId: 1, shortIds: "42" },
      { projectId: 1, shortIds: "43" },
    ]);
  });
});
