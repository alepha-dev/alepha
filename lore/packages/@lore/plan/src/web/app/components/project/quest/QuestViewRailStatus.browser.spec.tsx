import { projectFixture } from "@lore/core/testing";
import { currentProjectAtom, I18n, ResourceRailRegistry } from "@lore/core/web";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { $inject, Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { $page, AlephaReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { AlephaFake, FakeProvider } from "alepha/testing/faker";
import { afterEach, describe, it } from "vitest";

import {
  type QuestResource,
  questResourceSchema,
} from "../../../../../api/schemas/questResourceSchema.ts";
import { PlanI18n } from "../../../services/PlanI18n.ts";
import type { QuestStatusMoves } from "./questStatusMoves.ts";
import QuestViewRail from "./QuestViewRail.tsx";

/**
 * The rail's Status row (#Q5187): a picker of the statuses the quest may move
 * to from the one it has, forward and back, each running the page's verb.
 */
class Routes {
  quest = $page({
    name: "projectQuest",
    path: "/quests/:shortId",
    component: () => null,
  });
  epic = $page({
    name: "projectEpic",
    path: "/epics/:epicNumber",
    component: () => null,
  });
}

class Links extends LinkProvider {
  protected readonly faker = $inject(FakeProvider);

  /**
   * Every action answers `can() === false` and `[]`: the picker reads its
   * verbs from its props, never from the client.
   */
  override client(): any {
    const empty: any = async () => [];
    empty.can = () => false;
    return new Proxy({} as Record<string, unknown>, { get: () => empty });
  }

  public quest(over: Partial<QuestResource>): QuestResource {
    return {
      ...this.faker.generate(questResourceSchema),
      id: 1,
      shortId: 1,
      projectId: 1,
      title: "Ship it",
      commits: [],
      pullRequests: undefined,
      epicId: undefined,
      ...over,
    };
  }
}

describe("QuestViewRail status picker", () => {
  afterEach(() => {
    cleanup();
  });

  const ALL = [
    "ready",
    "draft",
    "accept",
    "stop",
    "complete",
    "markLanded",
    "hold",
    "unhold",
    "shelve",
    "unshelve",
  ] as const;

  const mount = async (
    value: QuestResource["metadata"]["status"],
    over: Partial<QuestResource> = {},
    verbs: QuestStatusMoves | "all" = "all",
  ) => {
    const alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaFake)
      .with({ provide: LinkProvider, use: Links })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(Routes);
    alepha.inject(I18n);
    alepha.inject(PlanI18n);
    alepha.inject(ResourceRailRegistry);
    await alepha.start();
    alepha.store.set(currentProjectAtom, {
      ...projectFixture({
        title: "Acme",
        slug: "acme",
        capabilities: ["plan"],
        options: {
          plan: {
            epics: false,
            releases: false,
            chrono: false,
            reminder: false,
            estimate: false,
          },
        },
      }),
    });

    const ran: string[] = [];
    const statusVerbs: QuestStatusMoves =
      verbs === "all"
        ? Object.fromEntries(
            ALL.map((verb) => [verb, { run: () => ran.push(verb) }]),
          )
        : verbs;
    const base = alepha.inject(Links).quest({
      acceptedAt: undefined,
      completedAt: undefined,
      heldAt: undefined,
      shelvedAt: undefined,
      draftAt: undefined,
      landingAt: undefined,
      ...over,
    });
    const quest = { ...base, metadata: { ...base.metadata, status: value } };
    const view = render(
      <AlephaContext.Provider value={alepha}>
        <QuestViewRail
          quest={quest}
          onUpdate={() => {}}
          onShelve={() => {}}
          onUnshelve={() => {}}
          onHold={() => {}}
          onUnhold={() => {}}
          onUnassign={() => {}}
          onReady={() => {}}
          onDraft={() => {}}
          statusVerbs={statusVerbs}
        />
      </AlephaContext.Provider>,
    );
    return { view, ran };
  };

  const options = async (view: ReturnType<typeof render>) => {
    fireEvent.click(view.getByTestId("quest-status-picker"));
    const items = await view.findAllByTestId("quest-status-option");
    return items.map((item) => [
      item.getAttribute("data-status"),
      item.getAttribute("data-verb"),
    ]);
  };

  it("offers a loose to-do quest Draft, In progress, On hold and Shelved", async ({
    expect,
  }) => {
    const { view, ran } = await mount("todo");

    expect(view.getByTestId("quest-status-picker").textContent).toContain(
      "To do",
    );
    expect(await options(view)).toEqual([
      ["draft", "draft"],
      ["in_progress", "accept"],
      ["on_hold", "hold"],
      ["shelved", "shelve"],
    ]);

    fireEvent.click(
      view
        .getAllByTestId("quest-status-option")
        .find((item) => item.getAttribute("data-verb") === "accept")!,
    );
    expect(ran).toEqual(["accept"]);
  });

  it("moves a started quest back to To do, or on to Completed", async ({
    expect,
  }) => {
    const { view } = await mount("in_progress", {
      acceptedAt: "2026-12-15T09:00:00.000Z",
    });

    expect(await options(view)).toEqual([
      ["todo", "stop"],
      ["completed", "complete"],
      ["on_hold", "hold"],
      ["shelved", "shelve"],
    ]);
  });

  it("moves a loose draft to To do, and a draft of an epic nowhere but the shelf", async ({
    expect,
  }) => {
    const loose = await mount("draft", { draftAt: "2026-12-15T09:00:00.000Z" });
    expect(await options(loose.view)).toEqual([
      ["todo", "ready"],
      ["shelved", "shelve"],
    ]);
    cleanup();

    const ofEpic = await mount("draft", {
      draftAt: "2026-12-15T09:00:00.000Z",
      epicId: 70,
    });
    expect(await options(ofEpic.view)).toEqual([["shelved", "shelve"]]);
  });

  it("completes a landing quest by Mark landed, and lifts a hold back to where it was", async ({
    expect,
  }) => {
    const landing = await mount("landing", {
      completedAt: "2026-12-15T09:00:00.000Z",
      landingAt: "2026-12-15T09:00:00.000Z",
    });
    expect(await options(landing.view)).toEqual([["completed", "markLanded"]]);
    cleanup();

    const held = await mount("on_hold", {
      acceptedAt: "2026-12-15T08:00:00.000Z",
      heldAt: "2026-12-15T09:00:00.000Z",
    });
    expect(await options(held.view)).toEqual([["in_progress", "unhold"]]);
    cleanup();

    const shelved = await mount("shelved", {
      shelvedAt: "2026-12-15T09:00:00.000Z",
    });
    expect(await options(shelved.view)).toEqual([["todo", "unshelve"]]);
    cleanup();

    const shelvedDraft = await mount("shelved", {
      shelvedAt: "2026-12-15T09:00:00.000Z",
      draftAt: "2026-12-15T08:00:00.000Z",
    });
    expect(await options(shelvedDraft.view)).toEqual([["draft", "unshelve"]]);
  });

  it("keeps a completed quest final, as text with the reason", async ({
    expect,
  }) => {
    const { view } = await mount("completed", {
      completedAt: "2026-12-15T09:00:00.000Z",
    });

    expect(view.queryByTestId("quest-status-picker")).toBeNull();
    const text = view.getByTestId("quest-status");
    expect(text.textContent).toContain("Completed");
    expect(text.getAttribute("title")).toBe(
      "A completed quest is final: it does not reopen.",
    );
  });

  it("lists only the verbs the mount passes, and disables a withheld one with its reason", async ({
    expect,
  }) => {
    const { view, ran } = await mount(
      "todo",
      {},
      {
        accept: {
          run: () => {},
          disabled: true,
          title: "Assigned to Ada",
        },
        shelve: { run: () => {} },
      },
    );

    expect(await options(view)).toEqual([
      ["in_progress", "accept"],
      ["shelved", "shelve"],
    ]);
    const accept = view
      .getAllByTestId("quest-status-option")
      .find((item) => item.getAttribute("data-verb") === "accept")!;
    expect(accept.getAttribute("title")).toBe("Assigned to Ada");
    expect(
      accept.getAttribute("aria-disabled") ??
        accept.getAttribute("data-disabled"),
    ).not.toBeNull();
    expect(ran).toEqual([]);
  });
});
