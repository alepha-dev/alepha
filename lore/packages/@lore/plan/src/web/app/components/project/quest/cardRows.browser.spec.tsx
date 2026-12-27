import {
  ElementReferenceRegistry,
  I18n,
  LoreViewer,
  type ReferenceItem,
  ReferenceRows,
} from "@lore/core/web";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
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

import { useEpicRows } from "../epics/useEpicRows.ts";
import { useQuestReferences } from "./useQuestReferences.ts";
import { useQuestRows } from "./useQuestRows.ts";

/**
 * The conversation of #Q6433: many bot cards on one page, each listing items
 * of its own, with the real rows, the real hooks and the real
 * `ui.repeated-action` rule over a memory HTTP client.
 */
describe("the rows of several cards (#Q6433)", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  let alepha: Alepha | undefined;

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  const PATHS = {
    listQuestRefs: "/api/projects/:projectId/quests/refs",
    getEpicRefs: "/api/getEpicRefs/:projectId",
    listProjectJobs: "/api/projects/:projectId/jobs",
  };

  const jobId = (n: number) =>
    `0193f000-0000-7000-8000-${String(n).padStart(12, "0")}`;

  const boot = async () => {
    const calls: Array<{ name: string; query: Record<string, unknown> }> = [];

    class HttpBackedLinkProvider extends LinkProvider {
      protected readonly http = this.alepha.inject(HttpClient);

      protected call(name: keyof typeof PATHS) {
        return async (config: {
          params: { projectId: number };
          query: Record<string, unknown>;
        }) => {
          calls.push({ name, query: config.query });
          const res = await this.http.fetchAction({
            host: "http://localhost",
            action: {
              method: "GET",
              path: PATHS[name],
              schema: { response: z.any() },
            },
            config: {
              params: { projectId: String(config.params.projectId) },
              query: config.query,
            } as any,
          });
          return res.data;
        };
      }

      override client(): any {
        return {
          listQuestRefs: this.call("listQuestRefs"),
          getEpicRefs: this.call("getEpicRefs"),
          listProjectJobs: this.call("listProjectJobs"),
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
    const asked = (url: string, name: string) =>
      (new URL(url).searchParams.get(name) ?? "").split(",").filter(Boolean);
    http.on("GET", `http://localhost${PATHS.listQuestRefs}`, (req) =>
      asked(req.url, "shortIds").map((n) => ({
        shortId: Number(n),
        title: `Quest ${n}`,
        status: "in_progress",
        objectives: { completed: 1, total: 2 },
      })),
    );
    http.on("GET", `http://localhost${PATHS.getEpicRefs}`, (req) =>
      asked(req.url, "numbers").map((n) => ({
        id: Number(n),
        number: Number(n),
        title: `Epic ${n}`,
        status: "ready",
        progress: { completed: 0, total: 3 },
      })),
    );
    http.on("GET", `http://localhost${PATHS.listProjectJobs}`, (req) => ({
      items: asked(req.url, "ids").map((id) => ({
        id,
        kind: "agent",
        status: "running",
        prompt: `prompt-${Number(id.slice(-12))}`,
      })),
    }));

    alepha.inject(I18n);
    alepha.inject(ReactRuntimeRules);
    const recorder = alepha.inject(RuntimeViolationRecorder);
    const registry = alepha.inject(ElementReferenceRegistry);
    const shared = {
      brokenKey: "quest.notFound",
      match: () => undefined,
      preview: () => null,
    };
    registry.register({
      ...shared,
      kind: "quest",
      order: 10,
      href: (slug, ref) => `/${slug}/quests/${ref.number}`,
      useReferences: useQuestReferences,
      useRows: useQuestRows,
    });
    registry.register({
      ...shared,
      kind: "epic",
      order: 20,
      href: (slug, ref) => `/${slug}/epics/${ref.number}`,
      useReferences: () => ({ refs: [] }),
      useRows: useEpicRows,
    });

    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    return { app: alepha, calls, recorder };
  };

  const card = (items: ReferenceItem[], key: number) => (
    <ReferenceRows key={key} items={items} projectId={1} projectSlug="acme" />
  );

  const ten = Array.from({ length: 10 }, (_, index) => index);

  it("ten cards listing different quests, beside an answer that names others, read them in one request", async ({
    expect,
  }) => {
    const { app, calls, recorder } = await boot();
    render(
      <AlephaContext.Provider value={app}>
        <LoreViewer
          element={{
            kind: "chat",
            projectId: 1,
            projectSlug: "acme",
            id: "msg-1",
          }}
          content="See [[#Q101]] and [[#Q102]]"
        />
        {ten.map((n) =>
          card(
            [
              { kind: "quest", id: String(2 * n + 1) },
              { kind: "quest", id: String(2 * n + 2) },
            ],
            n,
          ),
        )}
      </AlephaContext.Provider>,
    );

    await screen.findByText("Quest 20");
    await screen.findByText("Quest 101");
    const rows = screen.getAllByTestId("reference-row");
    expect(rows).toHaveLength(20);
    expect(rows[19].textContent).toBe("#Q20Quest 201/2In progress");
    expect(calls).toEqual([
      {
        name: "listQuestRefs",
        query: {
          shortIds: [...ten.flatMap((n) => [2 * n + 1, 2 * n + 2]), 101, 102]
            .sort((a, b) => a - b)
            .join(","),
          detail: true,
        },
      },
    ]);
    expect(recorder.of("ui.repeated-action")).toHaveLength(0);
  });

  it("cards that come one after the other, each beside a new link, stay within the limit", async ({
    expect,
  }) => {
    const { app, calls, recorder } = await boot();
    const show = (count: number) => (
      <AlephaContext.Provider value={app}>
        <LoreViewer
          element={{
            kind: "chat",
            projectId: 1,
            projectSlug: "acme",
            id: "msg-1",
          }}
          content={ten
            .slice(0, count)
            .map((n) => `- see [[#Q${100 + n}]]`)
            .join("\n")}
        />
        {ten
          .slice(0, count)
          .map((n) => card([{ kind: "quest", id: String(n + 1) }], n))}
      </AlephaContext.Provider>
    );
    const view = render(show(1));
    for (let count = 2; count <= 10; count++) {
      await new Promise((resolve) => setTimeout(resolve, 150));
      view.rerender(show(count));
    }
    await waitFor(
      () => {
        expect(screen.getByText("Quest 10")).toBeTruthy();
        expect(screen.getByText("Quest 109")).toBeTruthy();
      },
      { timeout: 5000 },
    );
    expect(calls.length).toBeLessThanOrEqual(5);
    expect(recorder.of("ui.repeated-action")).toHaveLength(0);
  });

  it("the epics and the jobs of ten cards are grouped the same way", async ({
    expect,
  }) => {
    const { app, calls, recorder } = await boot();
    render(
      <AlephaContext.Provider value={app}>
        {ten.map((n) =>
          card(
            [
              { kind: "epic", id: String(n + 1) },
              { kind: "job", id: jobId(n + 1) },
            ],
            n,
          ),
        )}
      </AlephaContext.Provider>,
    );

    await screen.findByText("Epic 10");
    await screen.findByText("prompt-10");
    expect(calls).toHaveLength(2);
    expect(calls).toContainEqual({
      name: "getEpicRefs",
      query: { numbers: "1,2,3,4,5,6,7,8,9,10" },
    });
    expect(calls).toContainEqual({
      name: "listProjectJobs",
      query: {
        ids: ten.map((n) => jobId(n + 1)).join(","),
        brief: true,
        limit: 10,
      },
    });
    expect(recorder.of("ui.repeated-action")).toHaveLength(0);
  });

  it("a new card listing a quest read a moment ago asks for its status again", async ({
    expect,
  }) => {
    const { app, calls } = await boot();
    const show = (cards: ReferenceItem[][]) => (
      <AlephaContext.Provider value={app}>
        {cards.map((items, index) => card(items, index))}
      </AlephaContext.Provider>
    );
    const first: ReferenceItem[] = [{ kind: "quest", id: "1" }];
    const view = render(show([first]));
    await screen.findByText("Quest 1");
    view.rerender(show([first, [...first, { kind: "quest", id: "2" }]]));
    await screen.findByText("Quest 2");
    expect(calls.map((it) => it.query.shortIds)).toEqual(["1", "1,2"]);
  });
});
