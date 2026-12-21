import { DialogProvider, Toaster } from "@alepha/ui";
import { ActionErrorToaster } from "@alepha/ui/shell";
import { projectFixture, virtualClientFake } from "@lore/core/testing";
import {
  currentProjectAtom,
  I18n,
  ResourceRailRegistry,
  PinnedPromptsSlot,
} from "@lore/core/web";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { $inject, Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { $page, AlephaReactRouter } from "alepha/react/router";
import { currentUserAtom } from "alepha/security";
import { LinkProvider } from "alepha/server/links";
import { AlephaFake, FakeProvider } from "alepha/testing/faker";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import type { EpicRefResource } from "../../../../../api/schemas/epicRefResourceSchema.ts";
import {
  type QuestResource,
  questResourceSchema,
} from "../../../../../api/schemas/questResourceSchema.ts";
import { currentEpicsAtom } from "../../../atoms/currentEpicsAtom.ts";
import { PlanI18n } from "../../../services/PlanI18n.ts";
import { WorkShell } from "../../../shell/WorkShell.ts";
import QuestView from "./QuestView.tsx";

/**
 * Refuses the shelve, and answers every read the page makes with nothing.
 */
class FakeLinkProvider extends LinkProvider {
  protected readonly faker = $inject(FakeProvider);

  shelveCalls = 0;

  /**
   * What the server answers for the project's epics, so a spec can make it
   * disagree with the loader's snapshot in `currentEpicsAtom`.
   */
  epicRefs: EpicRefResource[] = [];

  unassignCalls = 0;

  /**
   * The project's members, for the assignee picker.
   */
  users: Array<{
    id: string;
    username: string;
    firstName?: string;
    lastName?: string;
  }> = [];

  /**
   * The draft verbs and accept, in the order they were sent (#E178).
   */
  calls: string[] = [];

  // matches the real client's own loose virtual-action shape
  override client(): any {
    return virtualClientFake({
      shelveQuest: async () => {
        this.shelveCalls++;
        throw new Error("This quest has an open dependent (spec)");
      },
      getQuestLine: async () => ({ dependents: [] }),
      listQuestComments: async () => [],
      listQuestAttachments: async () => [],
      getProjectUsers: async () => this.users,
      unassignQuest: async () => {
        this.unassignCalls++;
        const quest = this.quest();
        return {
          ...quest,
          acceptedAt: undefined,
          acceptedBy: undefined,
          metadata: { ...quest.metadata, status: "todo" },
        };
      },
      listQuestTags: async () => [],
      getEpicRefs: async () => this.epicRefs,
      readyQuest: async () => {
        this.calls.push("ready");
        return this.status("todo");
      },
      draftQuest: async () => {
        this.calls.push("draft");
        return {
          ...this.status("draft"),
          draftAt: "2026-08-26T10:00:00.000Z",
        };
      },
      assignQuest: async (req: { body: { userId: string } }) => {
        this.calls.push(`assign:${req.body.userId}`);
        // Starts nothing (#E196): still todo, now the caller's.
        return { ...this.status("todo"), acceptedBy: req.body.userId };
      },
      acceptQuest: async () => {
        this.calls.push("accept");
        return {
          ...this.status("in_progress"),
          acceptedAt: "2026-08-26T10:00:00.000Z",
        };
      },
    });
  }

  /**
   * An unaccepted loose quest in `status`, as a verb answers it.
   */
  public status(status: QuestResource["metadata"]["status"]): QuestResource {
    const quest = this.quest();
    return {
      ...quest,
      acceptedAt: undefined,
      acceptedBy: undefined,
      metadata: { ...quest.metadata, status },
    };
  }

  public quest(): QuestResource {
    const generated = this.faker.generate(questResourceSchema);
    return {
      ...generated,
      id: 1,
      shortId: 1,
      projectId: 1,
      title: "Ship it",
      acceptedAt: "2026-08-26T10:00:00.000Z",
      // Nobody's unless a spec says so: a generated id would read as a
      // quest assigned to somebody else (#E196).
      acceptedBy: undefined,
      // Nor any bot's (#E251): a generated one would sign it.
      agentBot: undefined,
      createdByBot: undefined,
      completedByBot: undefined,
      completedAt: undefined,
      shelvedAt: undefined,
      heldAt: undefined,
      draftAt: undefined,
      epicId: undefined,
      feedbackId: undefined,
      dueAt: undefined,
      attachments: [],
      objectives: [],
      timerSessions: [],
      metadata: { ...generated.metadata, status: "in_progress" },
    };
  }
}

/**
 * The routes the page links to, so `Link` and `router.path` resolve.
 */
class Routes {
  quests = $page({
    name: "projectQuests",
    path: "/quests",
    component: () => null,
  });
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

/**
 * `QuestView`'s lifecycle verbs run `useQuestMutations` inside a `useAction`
 * each (#E59, #Q2328). Before, the handlers awaited the mutation with no
 * catch, so a refused shelve was an unhandled rejection and the page said
 * nothing. Now the root listener says why, exactly once, and the quest is
 * not shown as shelved.
 */
describe("QuestView", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  it("toasts a refused shelve exactly once", async () => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaFake)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n);
    alepha.inject(Routes);
    alepha.inject(I18n);
    alepha.inject(PlanI18n);
    // Work registers the reference and agent prompt kinds (#E75, #Q2624).
    alepha.inject(WorkShell);
    // Read by the quest rail (#E154), so it must exist before the lock.
    alepha.inject(ResourceRailRegistry);
    // Core's pins slot (#E175), read by the page's robot button.
    alepha.inject(PinnedPromptsSlot);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(currentProjectAtom, projectFixture());
    const fake = alepha.inject(FakeLinkProvider);

    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <Toaster visibleToasts={20} />
          <ActionErrorToaster />
          <QuestView quest={fake.quest()} />
        </DialogProvider>
      </AlephaContext.Provider>,
    );

    fireEvent.click(await screen.findByRole("button", { name: "Shelve" }));
    const confirm = await screen.findByRole("alertdialog");
    fireEvent.click(
      within(confirm).getByRole("button", { name: "Shelve quest" }),
    );

    const message = "This quest has an open dependent (spec)";
    await waitFor(() => expect(screen.getAllByText(message)).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(screen.getAllByText(message)).toHaveLength(1);
    expect(fake.shelveCalls).toBe(1);
    // Refused, so the rail still offers Shelve rather than Unshelve.
    expect(screen.getByRole("button", { name: "Shelve" })).toBeTruthy();
  });
  it("enables Accept on a quest whose epic was readied after the project loaded", async () => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaFake)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n);
    alepha.inject(Routes);
    alepha.inject(I18n);
    alepha.inject(PlanI18n);
    alepha.inject(WorkShell);
    // Read by the quest rail (#E154), so it must exist before the lock.
    alepha.inject(ResourceRailRegistry);
    // Core's pins slot (#E175), read by the page's robot button.
    alepha.inject(PinnedPromptsSlot);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(currentProjectAtom, projectFixture());
    // The loader's snapshot, taken while epic 7 was still a draft (#Q3759).
    alepha.store.set(currentEpicsAtom, [
      { id: 7, number: 7, title: "Plan", status: "draft" },
    ]);
    const fake = alepha.inject(FakeLinkProvider);
    // Readied since: the server says so.
    fake.epicRefs = [{ id: 7, number: 7, title: "Plan", status: "ready" }];
    const quest = fake.quest();

    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <QuestView
            quest={{
              ...quest,
              epicId: 7,
              acceptedAt: undefined,
              metadata: { ...quest.metadata, status: "todo" },
            }}
          />
        </DialogProvider>
      </AlephaContext.Provider>,
    );

    const accept = await screen.findByRole("button", {
      name: "Accept the quest",
    });
    await waitFor(() =>
      expect((accept as HTMLButtonElement).disabled).toBe(false),
    );
    expect(accept.getAttribute("title")).toBeNull();
    // The snapshot is refreshed too, so the other readers agree.
    expect(alepha.store.get(currentEpicsAtom)?.[0]?.status).toBe("ready");
  });

  it("still withholds Accept while the server reads the epic as a draft", async () => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaFake)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n);
    alepha.inject(Routes);
    alepha.inject(I18n);
    alepha.inject(PlanI18n);
    alepha.inject(WorkShell);
    // Read by the quest rail (#E154), so it must exist before the lock.
    alepha.inject(ResourceRailRegistry);
    // Core's pins slot (#E175), read by the page's robot button.
    alepha.inject(PinnedPromptsSlot);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(currentProjectAtom, projectFixture());
    const fake = alepha.inject(FakeLinkProvider);
    fake.epicRefs = [{ id: 7, number: 7, title: "Plan", status: "draft" }];
    const quest = fake.quest();

    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <QuestView
            quest={{
              ...quest,
              epicId: 7,
              acceptedAt: undefined,
              metadata: { ...quest.metadata, status: "todo" },
            }}
          />
        </DialogProvider>
      </AlephaContext.Provider>,
    );

    const accept = await screen.findByRole("button", {
      name: "Accept the quest",
    });
    await waitFor(() =>
      expect(accept.getAttribute("title")).toBe(
        "Epic 7 is not ready for development yet.",
      ),
    );
    expect((accept as HTMLButtonElement).disabled).toBe(true);
  });
  it("unassigns from the Assigned picker, through the rail's Unassign and its confirmation (#Q3758)", async () => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaFake)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n);
    alepha.inject(Routes);
    alepha.inject(I18n);
    alepha.inject(PlanI18n);
    alepha.inject(WorkShell);
    // Read by the quest rail (#E154), so it must exist before the lock.
    alepha.inject(ResourceRailRegistry);
    // Core's pins slot (#E175), read by the page's robot button.
    alepha.inject(PinnedPromptsSlot);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(currentProjectAtom, projectFixture());
    const fake = alepha.inject(FakeLinkProvider);
    const ada = "00000000-0000-4000-8000-0000000000a1";
    fake.users = [{ id: ada, username: "ada" }];
    const quest = { ...fake.quest(), acceptedBy: ada };

    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <QuestView quest={quest} />
        </DialogProvider>
      </AlephaContext.Provider>,
    );

    const picker = await screen.findByTestId("quest-assignee-picker");
    await waitFor(() =>
      expect((picker as HTMLButtonElement).disabled).toBe(false),
    );
    fireEvent.click(picker);
    const entry = await screen.findByTestId("quest-assignee-unassign");
    expect(entry.textContent).toBe("Unassigned");
    fireEvent.click(entry);

    const confirm = await screen.findByRole("alertdialog");
    fireEvent.click(within(confirm).getByRole("button", { name: "Unassign" }));
    await waitFor(() => expect(fake.unassignCalls).toBe(1));
  });

  it("draws the agent job working the quest in front of its member on the rail, linked to the job (#Q4353)", async () => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaFake)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n);
    alepha.inject(Routes);
    alepha.inject(I18n);
    alepha.inject(PlanI18n);
    alepha.inject(WorkShell);
    alepha.inject(ResourceRailRegistry);
    alepha.inject(PinnedPromptsSlot);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(currentProjectAtom, projectFixture());
    const fake = alepha.inject(FakeLinkProvider);
    const ada = "00000000-0000-4000-8000-0000000000a1";
    const jobId = "0b3c6a2e-1d4f-4a8b-9c7d-2e5f6a7b8c9d";
    fake.users = [{ id: ada, username: "ada" }];
    const quest = {
      ...fake.quest(),
      acceptedBy: ada,
      agentJobId: jobId,
      agentName: "claude",
    };

    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <QuestView quest={quest} />
        </DialogProvider>
      </AlephaContext.Provider>,
    );

    const agent = await screen.findByTestId("quest-agent-job");
    expect(agent.getAttribute("href")).toContain(`/jobs/${jobId}`);
    expect(
      within(agent).getByTestId("agent-avatar").getAttribute("data-agent"),
    ).toBe("claude");
    await waitFor(() =>
      expect(agent.getAttribute("aria-label")).toBe(
        "Claude Code, job 0b3c6a2e, working for ada",
      ),
    );
    // A hover card names it, not a title tooltip, and it does not pulse
    // (#Q4410).
    expect(agent.getAttribute("title")).toBeNull();
    expect(
      within(agent).getByTestId("agent-avatar").getAttribute("class"),
    ).not.toContain("animate-pulse");
    // The member's picker stays beside it, outside the link.
    const pair = screen.getByTestId("quest-assignee");
    expect(within(pair).getByTestId("quest-assignee-picker")).toBeTruthy();
    expect(agent.contains(screen.getByTestId("quest-assignee-picker"))).toBe(
      false,
    );
  });

  it("offers Answer in the composer only on a quest tagged needs-answer (#Q4348)", async () => {
    const mount = async (tags: string[]) => {
      alepha = Alepha.create()
        .with(AlephaLogger)
        .with(AlephaDateTime)
        .with(AlephaFake)
        .with({ provide: LinkProvider, use: FakeLinkProvider })
        .with(AlephaReact)
        .with(AlephaReactRouter)
        .with(AlephaReactI18n);
      alepha.inject(Routes);
      alepha.inject(I18n);
      alepha.inject(PlanI18n);
      alepha.inject(WorkShell);
      alepha.inject(ResourceRailRegistry);
      alepha.inject(PinnedPromptsSlot);
      await alepha.start();
      await alepha.inject(I18nProvider).setLang("en");
      alepha.store.set(currentProjectAtom, projectFixture());
      const fake = alepha.inject(FakeLinkProvider);
      const view = render(
        <AlephaContext.Provider value={alepha}>
          <DialogProvider>
            <QuestView quest={{ ...fake.quest(), tags }} />
          </DialogProvider>
        </AlephaContext.Provider>,
      );
      // The composer's own button: the page has mounted it.
      await screen.findByRole("button", { name: "Comment" });
      return view;
    };

    const tagged = await mount(["needs-answer"]);
    // Nothing typed yet, so there is nothing to answer with.
    const answer = screen.getByRole("button", { name: "Answer" });
    expect((answer as HTMLButtonElement).disabled).toBe(true);
    tagged.unmount();
    await alepha?.stop();

    await mount(["bug"]);
    expect(screen.queryByRole("button", { name: "Answer" })).toBeNull();
  });

  /**
   * A member with no picture shows their initials, in the trigger and in
   * every option, never the generic person glyph (#Q5206).
   */
  it("draws a member without a picture as their initials", async () => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaFake)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n);
    alepha.inject(Routes);
    alepha.inject(I18n);
    alepha.inject(PlanI18n);
    alepha.inject(WorkShell);
    alepha.inject(ResourceRailRegistry);
    alepha.inject(PinnedPromptsSlot);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(currentProjectAtom, projectFixture());
    const fake = alepha.inject(FakeLinkProvider);
    const ADA = "00000000-0000-4000-8000-0000000000a1";
    fake.users = [
      { id: ADA, username: "ada", firstName: "Ada", lastName: "Lovelace" },
    ];
    const quest = fake.quest();

    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <QuestView
            quest={{
              ...quest,
              acceptedAt: undefined,
              acceptedBy: ADA,
              metadata: { ...quest.metadata, status: "todo" },
            }}
          />
        </DialogProvider>
      </AlephaContext.Provider>,
    );

    const picker = await screen.findByTestId("quest-assignee-picker");
    await waitFor(() => expect(within(picker).getByText("AL")).toBeTruthy());
    await waitFor(() =>
      expect((picker as HTMLButtonElement).disabled).toBe(false),
    );
    fireEvent.click(picker);
    const option = await screen.findByTestId("quest-assignee-option");
    expect(within(option).getByText("AL")).toBeTruthy();
    expect(option.querySelector("svg.lucide-user")).toBeNull();
  });

  it("offers no Unassigned entry on a quest nobody holds", async () => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaFake)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n);
    alepha.inject(Routes);
    alepha.inject(I18n);
    alepha.inject(PlanI18n);
    alepha.inject(WorkShell);
    // Read by the quest rail (#E154), so it must exist before the lock.
    alepha.inject(ResourceRailRegistry);
    // Core's pins slot (#E175), read by the page's robot button.
    alepha.inject(PinnedPromptsSlot);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(currentProjectAtom, projectFixture());
    const fake = alepha.inject(FakeLinkProvider);
    fake.users = [
      { id: "00000000-0000-4000-8000-0000000000a1", username: "ada" },
    ];
    const quest = fake.quest();

    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <QuestView
            quest={{
              ...quest,
              acceptedAt: undefined,
              acceptedBy: undefined,
              metadata: { ...quest.metadata, status: "todo" },
            }}
          />
        </DialogProvider>
      </AlephaContext.Provider>,
    );

    const picker = await screen.findByTestId("quest-assignee-picker");
    await waitFor(() =>
      expect((picker as HTMLButtonElement).disabled).toBe(false),
    );
    fireEvent.click(picker);
    await screen.findByTestId("quest-assignee-option");
    expect(screen.queryByTestId("quest-assignee-unassign")).toBeNull();
  });

  /**
   * A loose quest's draft verbs sit in the rail, and Accept on a loose draft
   * marks it ready first, once confirmed. A draft of an epic offers neither
   * verb and links to the epic, whose status is what decides (#E178).
   */
  describe("assigned, not started (#Q4823)", () => {
    const ME = "00000000-0000-4000-8000-0000000000f1";
    const ADA = "00000000-0000-4000-8000-0000000000a1";

    const mount = async (holder: string) => {
      alepha = Alepha.create()
        .with(AlephaLogger)
        .with(AlephaDateTime)
        .with(AlephaFake)
        .with({ provide: LinkProvider, use: FakeLinkProvider })
        .with(AlephaReact)
        .with(AlephaReactRouter)
        .with(AlephaReactI18n);
      alepha.inject(Routes);
      alepha.inject(I18n);
      alepha.inject(PlanI18n);
      alepha.inject(WorkShell);
      alepha.inject(ResourceRailRegistry);
      alepha.inject(PinnedPromptsSlot);
      await alepha.start();
      await alepha.inject(I18nProvider).setLang("en");
      alepha.store.set(currentProjectAtom, projectFixture());
      alepha.store.set(currentUserAtom, { id: ME, roles: ["user"] });
      const fake = alepha.inject(FakeLinkProvider);
      fake.users = [
        { id: ADA, username: "ada" },
        { id: ME, username: "me" },
      ];

      render(
        <AlephaContext.Provider value={alepha}>
          <DialogProvider>
            <QuestView quest={{ ...fake.status("todo"), acceptedBy: holder }} />
          </DialogProvider>
        </AlephaContext.Provider>,
      );
      return fake;
    };

    it("reads Start on a todo quest assigned to you, and starts it", async () => {
      const fake = await mount(ME);

      fireEvent.click(
        await screen.findByRole("button", { name: "Start the quest" }),
      );

      await screen.findByRole("button", { name: "Complete quest" });
      expect(fake.calls).toEqual(["accept"]);
    });

    it("offers Assign to me instead of Accept on another's quest, which stays todo and becomes yours", async () => {
      const fake = await mount(ADA);

      expect(screen.queryByRole("button", { name: "Accept the quest" })).toBe(
        null,
      );
      const takeOver = await screen.findByTestId("quest-assign-to-me");
      await waitFor(() =>
        expect(takeOver.getAttribute("title")).toContain("ada"),
      );
      fireEvent.click(takeOver);

      await screen.findByRole("button", { name: "Start the quest" });
      expect(fake.calls).toEqual([`assign:${ME}`]);
    });
  });

  describe("draft", () => {
    const mount = async (quest: (fake: FakeLinkProvider) => QuestResource) => {
      alepha = Alepha.create()
        .with(AlephaLogger)
        .with(AlephaDateTime)
        .with(AlephaFake)
        .with({ provide: LinkProvider, use: FakeLinkProvider })
        .with(AlephaReact)
        .with(AlephaReactRouter)
        .with(AlephaReactI18n);
      alepha.inject(Routes);
      alepha.inject(I18n);
      alepha.inject(PlanI18n);
      alepha.inject(WorkShell);
      alepha.inject(ResourceRailRegistry);
      alepha.inject(PinnedPromptsSlot);
      await alepha.start();
      await alepha.inject(I18nProvider).setLang("en");
      alepha.store.set(currentProjectAtom, projectFixture());
      const fake = alepha.inject(FakeLinkProvider);

      render(
        <AlephaContext.Provider value={alepha}>
          <DialogProvider>
            <QuestView quest={quest(fake)} />
          </DialogProvider>
        </AlephaContext.Provider>,
      );
      return fake;
    };

    const looseDraft = (fake: FakeLinkProvider): QuestResource => ({
      ...fake.status("draft"),
      draftAt: "2026-08-26T10:00:00.000Z",
    });

    it("offers Mark as ready on a loose draft, and no hold", async () => {
      const fake = await mount(looseDraft);

      fireEvent.click(
        await screen.findByRole("button", { name: "Mark as ready" }),
      );

      await screen.findByRole("button", { name: "Mark as draft" });
      expect(fake.calls).toEqual(["ready"]);
      expect(screen.queryByRole("button", { name: "Mark as ready" })).toBe(
        null,
      );
    });

    it("hides Put on hold on a draft, which the server refuses", async () => {
      await mount(looseDraft);

      await screen.findByRole("button", { name: "Mark as ready" });
      expect(screen.queryByRole("button", { name: "Put on hold" })).toBe(null);
    });

    it("leaves the Assigned picker open on a draft, which may be assigned and stays a draft (#E196)", async () => {
      await mount((fake) => {
        fake.users = [
          { id: "00000000-0000-4000-8000-0000000000a1", username: "ada" },
        ];
        return looseDraft(fake);
      });

      const picker = await screen.findByTestId("quest-assignee-picker");
      await waitFor(() =>
        expect((picker as HTMLButtonElement).disabled).toBe(false),
      );
    });

    it("offers Mark as draft on a loose to-do quest", async () => {
      const fake = await mount((it) => it.status("todo"));

      fireEvent.click(
        await screen.findByRole("button", { name: "Mark as draft" }),
      );

      await screen.findByRole("button", { name: "Mark as ready" });
      expect(fake.calls).toEqual(["draft"]);
    });

    it("confirms before Accept marks a loose draft ready, then accepts it", async () => {
      const fake = await mount(looseDraft);

      fireEvent.click(
        await screen.findByRole("button", { name: "Accept the quest" }),
      );
      const confirm = await screen.findByRole("alertdialog");
      expect(confirm.textContent).toContain("Mark this quest as ready?");
      fireEvent.click(
        within(confirm).getByRole("button", {
          name: "Mark as ready and accept",
        }),
      );

      await waitFor(() => expect(fake.calls).toEqual(["ready", "accept"]));
    });

    it("sends nothing when the Accept confirm is cancelled", async () => {
      const fake = await mount(looseDraft);

      fireEvent.click(
        await screen.findByRole("button", { name: "Accept the quest" }),
      );
      const confirm = await screen.findByRole("alertdialog");
      fireEvent.click(within(confirm).getByRole("button", { name: "Cancel" }));

      await waitFor(() => expect(screen.queryByRole("alertdialog")).toBe(null));
      expect(fake.calls).toEqual([]);
    });

    it("links a draft of an epic to its epic, with no per-quest verb", async () => {
      await mount((fake) => {
        fake.epicRefs = [{ id: 7, number: 7, title: "Plan", status: "draft" }];
        return { ...looseDraft(fake), epicId: 7 };
      });

      const line = await screen.findByTestId("quest-draft-epic");
      expect(line.textContent).toBe("Draft until Epic 7 is ready");
      expect(line.getAttribute("href")).toBe("/epics/7");
      expect(screen.queryByRole("button", { name: "Mark as ready" })).toBe(
        null,
      );
      expect(screen.queryByRole("button", { name: "Mark as draft" })).toBe(
        null,
      );
    });
  });

  describe("edit (#Q5173)", () => {
    const mount = async (context?: "page" | "dialog") => {
      alepha = Alepha.create()
        .with(AlephaLogger)
        .with(AlephaDateTime)
        .with(AlephaFake)
        .with({ provide: LinkProvider, use: FakeLinkProvider })
        .with(AlephaReact)
        .with(AlephaReactRouter)
        .with(AlephaReactI18n);
      alepha.inject(Routes);
      alepha.inject(I18n);
      alepha.inject(PlanI18n);
      alepha.inject(WorkShell);
      alepha.inject(ResourceRailRegistry);
      alepha.inject(PinnedPromptsSlot);
      await alepha.start();
      await alepha.inject(I18nProvider).setLang("en");
      alepha.store.set(currentProjectAtom, projectFixture());
      const fake = alepha.inject(FakeLinkProvider);

      render(
        <AlephaContext.Provider value={alepha}>
          <DialogProvider>
            <QuestView quest={fake.status("todo")} context={context} />
          </DialogProvider>
        </AlephaContext.Provider>,
      );
    };

    it("is the rail's first action, above Duplicate, and the header carries no pen", async () => {
      await mount();

      const edit = await screen.findByTestId("quest-edit");
      expect(edit.textContent).toBe("Edit");
      const actions = edit.parentElement!;
      expect(actions.firstElementChild).toBe(edit);
      expect(edit.nextElementSibling?.textContent).toBe("Duplicate");
      expect(screen.getAllByRole("button", { name: "Edit" })).toEqual([edit]);
      expect(document.querySelector("header [aria-label='Edit']")).toBe(null);

      fireEvent.click(edit);
      expect((await screen.findByRole("dialog")).textContent).toContain(
        "Update quest",
      );
    });

    it("stays on the quest dialog, which withholds the lifecycle verbs", async () => {
      await mount("dialog");

      expect(await screen.findByTestId("quest-edit")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Accept the quest" })).toBe(
        null,
      );
    });
  });
});
