import { DialogProvider } from "@alepha/ui";
import { projectFixture } from "@lore/core/testing";
import {
  currentProjectAtom,
  I18n,
  PinnedPromptsSlot,
  settleBulk,
} from "@lore/core/web";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { Alepha, RuntimeViolationRecorder } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import {
  $page,
  AlephaReactRouter,
  ReactRuntimeRules,
} from "alepha/react/router";
import { HttpClient, MemoryHttpClient } from "alepha/server";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { currentReleasesAtom } from "../../../atoms/currentReleasesAtom.ts";
import { PlanI18n } from "../../../services/PlanI18n.ts";
import { WorkShell } from "../../../shell/WorkShell.ts";
import {
  type QuestMutations,
  useQuestMutations,
} from "../../shared/useQuestMutations.ts";
import ProjectEpics from "./ProjectEpics.tsx";

const COUNT = 7;

/**
 * Every action over `HttpClient`, so each call fires the hook the rule
 * listens to. `written` names the action of each write, in order.
 */
class HttpBackedLinkProvider extends LinkProvider {
  protected readonly http = this.alepha.inject(HttpClient);

  public readonly written: string[] = [];

  protected readonly epics = Array.from({ length: COUNT }, (_, index) => ({
    id: index + 1,
    number: index + 1,
    projectId: 1,
    title: `Epic ${index + 1}`,
    description: "",
    status: "draft",
    createdAt: "2026-09-01T10:00:00.000Z",
    updatedAt: "2026-09-01T10:00:00.000Z",
    progress: { completed: 0, inProgress: 0, shelved: 0, total: 0 },
  }));

  protected action(name: string) {
    return Object.assign(
      async (config: any, options?: any) => {
        if (name === "getEpics") return [...this.epics];
        if (name === "countOpenQuests") return { count: 0 };
        if (config?.params?.id === undefined) {
          return Object.assign([], { content: [], items: [] });
        }
        this.written.push(name);
        await this.http.fetchAction({
          host: "http://localhost",
          action: { method: "POST", path: `/api/${name}/:id`, schema: {} },
          config,
          options,
        } as never);
        return { id: config.params.id };
      },
      { can: () => true },
    );
  }

  override client(): any {
    return new Proxy({}, { get: (_target, name) => this.action(String(name)) });
  }
}

class Routes {
  epic = $page({
    name: "projectEpic",
    path: "/epics/:epicNumber",
    component: () => null,
  });
}

describe("bulk actions and ui.repeated-action (#Q6436)", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
    localStorage.clear();
  });

  const boot = async () => {
    alepha = Alepha.create({ env: { LOG_LEVEL: "error" } })
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: HttpClient, use: MemoryHttpClient })
      .with({ provide: LinkProvider, use: HttpBackedLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(Routes);
    alepha.inject(I18n);
    alepha.inject(PlanI18n);
    alepha.inject(WorkShell);
    alepha.inject(PinnedPromptsSlot);
    alepha.inject(ReactRuntimeRules);
    const http = alepha.inject(HttpClient) as MemoryHttpClient;
    for (const name of WRITES) {
      http.on("POST", `http://localhost/api/${name}/:id`, () => ({}));
    }
    const recorder = alepha.inject(RuntimeViolationRecorder);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(currentProjectAtom, projectFixture() as never);
    const links = alepha.inject(LinkProvider) as HttpBackedLinkProvider;
    return { alepha, links, recorder };
  };

  const WRITES = [
    "updateEpic",
    "shelveQuest",
    "unshelveQuest",
    "readyQuest",
    "deleteQuest",
    "assignQuest",
    "updateQuestById",
  ];

  const ids = Array.from({ length: COUNT }, (_, index) => index + 1);

  it("sets the release of 7 epics from the bulk bar, and reports nothing", async () => {
    const { alepha, links, recorder } = await boot();
    alepha.store.set(currentReleasesAtom, [
      {
        id: 8,
        projectId: 1,
        number: 8,
        tag: "0.29.0",
        title: "0.29.0",
        description: "",
        createdAt: "2026-08-26T10:00:00.000Z",
        updatedAt: "2026-08-26T10:00:00.000Z",
        progress: { completed: 0, inProgress: 0, shelved: 0, total: 0 },
      },
    ] as never);
    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <ProjectEpics />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
    for (const id of ids) {
      const link = await screen.findByRole("link", {
        name: `#E${id} - Epic ${id}`,
      });
      fireEvent.click(within(link.closest("tr")!).getByRole("checkbox"));
    }
    const release = await waitFor(() => {
      const found = screen
        .getAllByRole("button", { name: "Release" })
        .find((button) => button.getAttribute("aria-haspopup"));
      expect(found).toBeTruthy();
      return found!;
    });
    fireEvent.click(release);
    fireEvent.click(await screen.findByRole("menuitem", { name: /0\.29\.0/ }));

    await waitFor(() =>
      expect(links.written).toEqual(ids.map(() => "updateEpic")),
    );
    expect(recorder.of("ui.repeated-action")).toHaveLength(0);
  });

  it("runs every bulk action of 7 quests, and reports nothing", async () => {
    const { alepha, links, recorder } = await boot();
    let mutations: QuestMutations | undefined;
    const Probe = () => {
      mutations = useQuestMutations();
      return null;
    };
    render(
      <AlephaContext.Provider value={alepha}>
        <Probe />
      </AlephaContext.Provider>,
    );

    await mutations!.shelveMany(ids);
    await mutations!.unshelveMany(ids);
    await mutations!.readyMany(ids);
    await mutations!.removeMany(ids);
    await mutations!.assignMany(ids, "00000000-0000-4000-8000-000000000001");
    await mutations!.attachToRelease(ids, 8);

    for (const name of WRITES.slice(1)) {
      expect(
        links.written.filter((it) => it === name),
        name,
      ).toHaveLength(COUNT);
    }
    expect(recorder.of("ui.repeated-action")).toHaveLength(0);
  });

  it("still reports 7 calls made one by one, right after a bulk action of the same kind", async () => {
    const { links, recorder } = await boot();
    const api = links.client();

    await settleBulk(ids, (id, options) =>
      api.updateEpic({ params: { id } }, options),
    );
    expect(recorder.of("ui.repeated-action")).toHaveLength(0);

    for (const id of ids) await api.updateEpic({ params: { id } });
    expect(recorder.of("ui.repeated-action")).toHaveLength(1);
  });
});
