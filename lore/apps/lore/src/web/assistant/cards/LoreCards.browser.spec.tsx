import type { TraceLoreCard } from "@lore/core/schemas";
import { projectFixture, virtualClientFake } from "@lore/core/testing";
import {
  currentProjectAtom,
  ElementReferenceRegistry,
  I18n,
  type JobChildCardContext,
  type JobChildCardStep,
  PinnedPromptsSlot,
} from "@lore/core/web";
import { PlanI18n } from "@lore/plan/web";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { $page, AlephaReactRouter } from "alepha/react/router";
import { currentUserAtom } from "alepha/security";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { AppI18n } from "../../AppI18n.ts";
import { useJobLoreCards } from "./useJobLoreCards.tsx";

let quests: Record<string, unknown>[] = [];
const refReads: string[] = [];
const calls: string[] = [];
const ran: string[] = [];

class FakeLinkProvider extends LinkProvider {
  override client(): any {
    return virtualClientFake({
      listQuestRefs: async (input: { query: { shortIds: string } }) => {
        refReads.push(input.query.shortIds);
        const asked = new Set(input.query.shortIds.split(",").map(Number));
        return quests.filter((it) => asked.has(it.shortId as number));
      },
      listFolioRefs: async (input: { query: { shortIds: string } }) =>
        input.query.shortIds
          .split(",")
          .map((id) => ({ shortId: Number(id), title: `Folio ${id}` })),
      getQuestByShortId: async () => ({
        objectives: [
          { id: 0, title: "Route", completed: true },
          { id: 1, title: "Spec", completed: false },
        ],
      }),
      assignQuest: async (input: { params: { id: number } }) => {
        calls.push(`assign ${input.params.id}`);
        quests = quests.map((it) => ({ ...it, acceptedBy: "u-1" }));
        return { id: input.params.id, projectId: 7, shortId: 12, history: [] };
      },
      readyQuest: async (input: { params: { id: number } }) => {
        calls.push(`ready ${input.params.id}`);
        quests = quests.map((it) => ({ ...it, status: "todo" }));
        return { id: input.params.id, projectId: 7, shortId: 12, history: [] };
      },
    });
  }
}

class StubRoutes {
  home = $page({ path: "/", component: () => null });
}

const boot = async () => {
  const alepha = Alepha.create()
    .with({ provide: LinkProvider, use: FakeLinkProvider })
    .with(AlephaLogger)
    .with(AlephaDateTime)
    .with(AlephaReact)
    .with(AlephaReactI18n)
    .with(AlephaReactRouter)
    .with(StubRoutes);
  alepha.inject(I18n);
  alepha.inject(AppI18n);
  alepha.inject(PlanI18n);
  alepha.inject(PinnedPromptsSlot).fill({
    Button: () => null,
    usePins: (options) => ({
      rowGroup: () => [],
      runs: (_page, item) =>
        options?.enabled
          ? [
              {
                key: "start",
                title: "Work the quest",
                run: () => ran.push(item.value),
              },
            ]
          : [],
      dialog: null,
    }),
  });
  const references = alepha.inject(ElementReferenceRegistry);
  ["quest", "folio", "epic"].forEach((kind, order) => {
    const path = `${kind}s`;
    references.register({
      kind: kind as "quest",
      order,
      brokenKey: "folios.wikilink.broken.questNotFound",
      href: (slug, ref) => `/${slug}/${path}/${ref.number}`,
      match: (href, slug) =>
        new RegExp(`^/${slug}/${path}/(\\d+)$`).exec(href)?.[1],
      preview: () => null,
      useReferences: () => ({
        refs: [{ number: 12, title: "Twelve" }],
      }),
    });
  });
  await alepha.start();
  await alepha.inject(I18nProvider).setLang("en");
  alepha.store.set(
    currentProjectAtom,
    projectFixture({
      id: 7,
      slug: "acme",
      permissions: ["quest:read", "quest:update", "folio:read"],
    }),
  );
  alepha.store.set(currentUserAtom, { id: "u-1", name: "Ada" });
  return alepha;
};

const step = (
  id: string,
  card: Partial<TraceLoreCard>,
  state: JobChildCardStep["state"] = "done",
): JobChildCardStep => ({
  id,
  name: String(card.tool),
  state,
  run: 0,
  card: {
    type: "lore",
    tool: "quest_create",
    entity: "quest",
    created: true,
    ...card,
  } as TraceLoreCard,
});

const Harness = (props: { steps: JobChildCardStep[] }) => {
  const context: JobChildCardContext = {
    projectId: 7,
    projectSlug: "acme",
    hostJobId: "",
    hostJobIds: [],
    running: false,
    toolSteps: props.steps,
  };
  const { renderForStep } = useJobLoreCards(context);
  return (
    <>
      {props.steps.map((it) => (
        <div key={it.id} data-testid={`step-${it.id}`}>
          {renderForStep(it, { folded: false })}
        </div>
      ))}
    </>
  );
};

const draw = async (steps: JobChildCardStep[]) => {
  const alepha = await boot();
  const tree = (next: JobChildCardStep[]) => (
    <AlephaContext.Provider value={alepha}>
      <Harness steps={next} />
    </AlephaContext.Provider>
  );
  const view = render(tree(steps));
  return {
    alepha,
    update: (next: JobChildCardStep[]) => view.rerender(tree(next)),
  };
};

const FILED: Partial<TraceLoreCard> = {
  number: 12,
  title: "Follow the icon",
  status: "todo",
  area: "lore/ui",
  priority: "medium",
  size: 2,
  excerpt: "The glow takes the colour of the slug.",
  objectives: ["Route", "Spec"],
};

const LIVE = {
  id: 112,
  shortId: 12,
  title: "Follow the icon",
  status: "todo",
  area: "lore/ui",
  priority: "medium",
  size: 2,
  objectives: { completed: 0, total: 2 },
};

describe("Lore cards (#Q6591)", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  beforeEach(() => {
    quests = [LIVE];
    for (const list of [refReads, calls, ran]) list.length = 0;
  });

  afterEach(() => {
    cleanup();
  });

  describe("a quest", () => {
    it("is written under the pen, then stands filed", async () => {
      const { alepha, update } = await draw([
        step("a", { writing: { at: "title" } }, "running"),
      ]);
      const card = () => screen.getByTestId("lore-quest-card");
      expect(card().dataset.state).toBe("writing");
      expect(within(card()).getByTestId("lore-ink")).toBeDefined();
      expect(within(card()).getByText("New quest")).toBeDefined();

      const tail = "The glow takes the colour of the slug.";
      update([
        step(
          "a",
          {
            title: "Follow the icon",
            writing: { at: "text", tail, length: tail.length },
          },
          "running",
        ),
      ]);
      await waitFor(
        () => {
          expect(within(card()).getByTestId("job-lore-title").textContent).toBe(
            "Follow the icon",
          );
          expect(within(card()).getByTestId("lore-writing").textContent).toBe(
            tail,
          );
        },
        { timeout: 4000 },
      );
      expect(within(card()).getByTestId("lore-pen")).toBeDefined();
      // Nothing is read, and nothing offered, of a quest that is not there.
      expect(refReads).toEqual([]);
      expect(screen.queryByTestId("lore-assign")).toBeNull();

      update([step("a", FILED)]);
      expect(card().dataset.state).toBe("done");
      expect(within(card()).getByTestId("job-lore-ref").textContent).toBe(
        "#Q12",
      );
      expect(within(card()).getByTestId("lore-status").textContent).toBe(
        "To do",
      );
      expect(within(card()).getByTestId("lore-excerpt").textContent).toBe(tail);
      expect(within(card()).queryByTestId("lore-writing")).toBeNull();
      await waitFor(() => {
        expect(screen.queryByTestId("lore-pen")).toBeNull();
      });
      await alepha.stop();
    });

    it("follows the quest as it is now, not as it was filed", async () => {
      quests = [
        {
          ...LIVE,
          title: "Renamed since",
          status: "in_progress",
          acceptedBy: "u-2",
          objectives: { completed: 1, total: 3 },
        },
      ];
      const { alepha } = await draw([step("a", FILED)]);
      await waitFor(() => {
        expect(screen.getByTestId("lore-status").dataset.status).toBe(
          "in_progress",
        );
      });
      expect(screen.getByTestId("job-lore-title").textContent).toBe(
        "Renamed since",
      );
      expect(screen.getByTestId("lore-objectives-toggle").textContent).toBe(
        "1 of 3 objectives",
      );
      expect(screen.getByTestId("lore-quest-holder")).toBeDefined();
      // Somebody works on it: neither is offered.
      expect(screen.queryByTestId("lore-assign")).toBeNull();
      expect(screen.queryByTestId("lore-run")).toBeNull();
      await alepha.stop();
    });

    it("opens its objectives, the done ones read then", async () => {
      const { alepha } = await draw([step("a", FILED)]);
      await screen.findByTestId("lore-assign");
      fireEvent.click(screen.getByTestId("lore-objectives-toggle"));
      await waitFor(() => {
        expect(
          screen.getByTestId("lore-objectives").querySelector(".line-through")
            ?.textContent,
        ).toBe("Route");
      });
      await alepha.stop();
    });

    it("is assigned to me and given to a job from the card", async () => {
      const { alepha } = await draw([step("a", FILED)]);
      fireEvent.click(await screen.findByTestId("lore-run"));
      expect(ran).toEqual(["12"]);
      fireEvent.click(screen.getByTestId("lore-assign"));
      await waitFor(() => {
        expect(screen.getByTestId("lore-quest-holder")).toBeDefined();
      });
      expect(calls).toEqual(["assign 112"]);
      expect(screen.queryByTestId("lore-assign")).toBeNull();
      await alepha.stop();
    });

    it("is marked ready from the card while a draft", async () => {
      quests = [{ ...LIVE, status: "draft" }];
      const { alepha } = await draw([step("a", { ...FILED, status: "draft" })]);
      fireEvent.click(await screen.findByTestId("lore-ready"));
      await waitFor(() => {
        expect(screen.getByTestId("lore-status").dataset.status).toBe("todo");
      });
      expect(calls).toEqual(["ready 112"]);
      await alepha.stop();
    });

    it("of another project is neither read nor linked", async () => {
      const { alepha } = await draw([step("a", { ...FILED, project: 8 })]);
      expect(screen.getByTestId("job-lore-ref").tagName).toBe("SPAN");
      expect(screen.getByTestId("lore-status").dataset.status).toBe("todo");
      expect(refReads).toEqual([]);
      expect(screen.queryByTestId("lore-assign")).toBeNull();
      await alepha.stop();
    });

    it("says why Lore refused it", async () => {
      const { alepha } = await draw([
        step("a", { title: "Too much", error: "Unknown area" }, "failed"),
      ]);
      const card = screen.getByTestId("lore-refused-card");
      expect(card.textContent).toContain("Quest not filed");
      expect(within(card).getByTestId("lore-error").textContent).toBe(
        "Unknown area",
      );
      await alepha.stop();
    });
  });

  it("puts quests filed in a row in one card, read in one request", async () => {
    quests = [LIVE, { ...LIVE, id: 113, shortId: 13, status: "in_progress" }];
    const { alepha } = await draw([
      step("a", FILED),
      step("b", { ...FILED, number: 13, title: "The second" }),
      step("c", { title: "The third", writing: { at: "title" } }, "running"),
    ]);
    const card = within(screen.getByTestId("step-a")).getByTestId(
      "lore-quests-card",
    );
    expect(card.textContent).toContain("2 quests filed");
    expect(within(card).getAllByTestId("lore-quests-row")).toHaveLength(3);
    expect(screen.getByTestId("step-b").childElementCount).toBe(0);
    expect(screen.getByTestId("step-c").childElementCount).toBe(0);
    await waitFor(() => {
      expect(
        within(card)
          .getAllByTestId("lore-status")
          .map((it) => it.dataset.status),
      ).toEqual(["todo", "in_progress"]);
    });
    expect(refReads).toEqual(["12,13"]);
    await alepha.stop();
  });

  it("shows an update's old and new values, and the old ones it knows while it is written", async () => {
    const update = {
      tool: "quest_update",
      created: undefined,
      number: 12,
    } as const;
    const { alepha, update: next } = await draw([
      step(
        "a",
        {
          ...update,
          changes: [{ field: "priority", to: "high" }],
          writing: { at: "fields" },
        },
        "running",
      ),
    ]);
    const field = (name: string) =>
      screen
        .getAllByTestId("lore-change")
        .find((it) => it.dataset.field === name)!;
    await waitFor(() => {
      expect(field("priority").querySelector("del")?.textContent).toBe(
        "medium",
      );
    });
    next([
      step("a", {
        ...update,
        title: "Follow the icon",
        changes: [
          { field: "priority", from: "medium", to: "high" },
          { field: "description", added: 4, removed: 1 },
        ],
      }),
    ]);
    expect(field("priority").textContent).toBe("mediumhigh");
    expect(field("description").textContent).toContain("+4");
    expect(screen.getByTestId("lore-update-card").textContent).toContain(
      "Updated",
    );
    await alepha.stop();
  });

  it("shows a folio written, its title read when the call did not say it", async () => {
    const { alepha } = await draw([
      step("a", {
        tool: "folio_update",
        entity: "folio",
        created: undefined,
        number: 4,
        excerpt: "What we decided.",
      }),
    ]);
    const card = screen.getByTestId("lore-text-card");
    await waitFor(() => {
      expect(within(card).getByTestId("job-lore-title").textContent).toBe(
        "Folio 4",
      );
    });
    expect(within(card).getByTestId("lore-excerpt").textContent).toBe(
      "What we decided.",
    );
    await alepha.stop();
  });
});
