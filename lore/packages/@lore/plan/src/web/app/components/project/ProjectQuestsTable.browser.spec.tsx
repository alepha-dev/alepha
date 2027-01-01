import { DialogProvider, Toaster } from "@alepha/ui";
import { ActionErrorToaster } from "@alepha/ui/shell";
import { projectFixture } from "@lore/core/testing";
import {
  currentProjectAtom,
  I18n,
  PinnedPromptsSlot,
  UserPreferenceChanges,
} from "@lore/core/web";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime, DateTimeProvider } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { $page, AlephaReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
} from "vitest";

import type { QuestResource } from "../../../../api/schemas/questResourceSchema.ts";
import { currentAreasAtom } from "../../atoms/currentAreasAtom.ts";
import { currentEpicsAtom } from "../../atoms/currentEpicsAtom.ts";
import { currentReleasesAtom } from "../../atoms/currentReleasesAtom.ts";
import { PlanI18n } from "../../services/PlanI18n.ts";
import { WorkShell } from "../../shell/WorkShell.ts";
import { STATUS_TONE } from "./epics/epicStatus.ts";
import ProjectQuestsTable from "./ProjectQuestsTable.tsx";
import { QUEST_STATUS_TONE } from "./quest/questChips.ts";

const questOf = (
  id: number,
  title: string,
  shelved = false,
  epicId?: number,
): QuestResource =>
  ({
    id,
    shortId: id,
    projectId: 1,
    title,
    epicId,
    description: "",
    priority: "medium",
    size: 1,
    tags: [],
    objectives: [],
    attachments: [],
    createdAt: "2026-09-02T10:00:00.000Z",
    updatedAt: "2026-09-02T10:00:00.000Z",
    shelvedAt: shelved ? "2026-09-02T11:00:00.000Z" : undefined,
    metadata: {
      status: shelved ? "shelved" : "todo",
      objectivesProgress: { completed: 0, waived: 0, total: 0 },
      totalTimeSpent: 0,
    },
  }) as unknown as QuestResource;

/**
 * Stands in for the HTTP-backed `useClient()` calls the table and the
 * create sheet make. Same substitution seam as
 * `ProjectFeedbackDetail.browser.spec.tsx` (`AGENTS.md`: never `vi.mock` /
 * `vi.spyOn`). `quests` is the list the fake serves, and `createQuest`
 * appends to it, so a refetch after a creation sees the new row exactly
 * as the server would show it.
 */
class FakeLinkProvider extends LinkProvider {
  quests: QuestResource[] = [questOf(1, "Existing quest")];
  /**
   * Every `getQuests` query, in order: a filter is proven by what it sends.
   */
  queries: Array<Record<string, unknown>> = [];
  created: string[] = [];
  fetches = 0;
  /**
   * Every `updateQuestById` body, in order. The release row menu is the one
   * caller that has to be read rather than watched for a side effect: it
   * writes `releaseId: null` to detach, and an absent key means something
   * else entirely, so the assertion is on what was sent.
   */
  updates: Array<Record<string, unknown>> = [];
  /**
   * How many times `deleteQuest` was asked. It always refuses.
   */
  deletes = 0;
  /**
   * Every `assignQuest` asked, as `[questId, userId]`. Quest 2 is refused,
   * the way the server refuses an assignee whose rank cannot work quests.
   */
  assigned: Array<[number, string]> = [];
  /**
   * The epic `createEpic` made, and every quest `attachQuest` filed under
   * it.
   */
  epics: string[] = [];
  attached: number[] = [];
  /**
   * Every quest `readyQuest` marked ready. Quest 3 is refused, the way the
   * server refuses one in a published release or deleted meanwhile.
   */
  readied: number[] = [];
  /**
   * The state `listProjectJobs` answers for an agent's job (#Q4410), set before a
   * mount.
   */
  static jobStatus = "running";
  /**
   * The ids of each `listProjectJobs` call, one entry per call.
   */
  jobReads: string[][] = [];
  /**
   * The user's preferences as the server holds them (#Q4417), by key. Static
   * so a spec can seed what "another device" saved before the mount, and
   * reset between specs.
   */
  static preferences: Record<string, Record<string, unknown>> = {};
  /**
   * Every `changeMyPreference` asked, as `[key, change]`.
   */
  savedPreferences: Array<[string, Record<string, unknown>]> = [];

  // matches the real client's own loose virtual-action shape
  override client(): any {
    const page = () => ({
      content: [...this.quests],
      totalElements: this.quests.length,
      totalPages: 1,
      number: 0,
      numberOfElements: this.quests.length,
    });
    // Every action carries `can()`, the way the real client's do: the table
    // gates its row actions and the create action through it.
    const action = <T extends (...args: any[]) => Promise<unknown>>(fn: T) =>
      Object.assign(fn, { can: () => true });
    return new Proxy(
      {
        getMyPreference: action(
          async (config: { params: { key: string } }) => ({
            key: config.params.key,
            value: FakeLinkProvider.preferences[config.params.key] ?? null,
          }),
        ),
        changeMyPreference: action(
          async (config: {
            params: { key: string };
            body: Record<string, unknown>;
          }) => {
            const { key } = config.params;
            this.savedPreferences.push([key, config.body]);
            const value = UserPreferenceChanges.apply(
              FakeLinkProvider.preferences[key] ?? {},
              config.body,
            );
            FakeLinkProvider.preferences[key] = value;
            return { key, value };
          },
        ),
        // The presets' badges, counted from the fake's own list the way the
        // server counts them (#Q4607): Open is every quest not shelved, Mine
        // every assigned one.
        getQuestPresets: action(async () => {
          return {
            counts: {
              open: this.quests.filter((q) => !q.shelvedAt).length,
              mine: this.quests.filter((q) => q.acceptedBy).length,
            },
          };
        }),
        shelveQuest: action(async (config: { params: { id: number } }) => {
          const quest = this.quests.find((q) => q.id === config.params.id);
          if (quest) quest.shelvedAt = "2026-09-02T12:00:00.000Z";
          return quest;
        }),
        getQuests: action(
          async (config: { query: Record<string, unknown> }) => {
            this.queries.push(config.query);
            this.fetches += 1;
            return page();
          },
        ),
        createQuest: action(async (config: { body: { title: string } }) => {
          const quest = questOf(this.quests.length + 1, config.body.title);
          this.quests.push(quest);
          this.created.push(config.body.title);
          return quest;
        }),
        listProjectJobs: action(async (config: { query: { ids: string } }) => {
          const ids = config.query.ids.split(",");
          this.jobReads.push(ids);
          return {
            items: ids.map((id) => ({
              id,
              status: FakeLinkProvider.jobStatus,
            })),
          };
        }),
        getProjectUsers: action(async () => [
          { id: "00000000-0000-4000-8000-0000000000aa", username: "ana" },
        ]),
        assignQuest: action(
          async (config: {
            params: { id: number };
            body: { userId: string };
          }) => {
            if (config.params.id === 2) {
              throw new Error("Cannot assign quest (spec)");
            }
            this.assigned.push([config.params.id, config.body.userId]);
            const quest = this.quests.find((q) => q.id === config.params.id);
            if (quest) quest.acceptedBy = config.body.userId;
            return quest;
          },
        ),
        createEpic: action(async (config: { body: { title: string } }) => {
          this.epics.push(config.body.title);
          return { id: 99, number: 12, title: config.body.title };
        }),
        attachQuest: action(async (config: { body: { questId: number } }) => {
          this.attached.push(config.body.questId);
          return { id: 99, number: 12 };
        }),
        readyQuest: action(async (config: { params: { id: number } }) => {
          if (config.params.id === 3) {
            throw new Error("Cannot mark quest ready (spec)");
          }
          this.readied.push(config.params.id);
          const quest = this.quests.find((q) => q.id === config.params.id);
          return { ...quest, draftAt: undefined };
        }),
        deleteQuest: action(async () => {
          this.deletes += 1;
          throw new Error("This quest is in a published release (spec)");
        }),
        updateQuestById: action(
          async (config: {
            params: { id: number };
            body: Record<string, unknown>;
          }) => {
            this.updates.push(config.body);
            const quest = this.quests.find((q) => q.id === config.params.id);
            if (quest) Object.assign(quest, config.body);
            return quest ?? this.quests[0];
          },
        ),
      } as Record<string, unknown>,
      {
        get: (target, prop: string) =>
          target[prop] ??
          // An empty array carrying `content` / `items` so it satisfies
          // callers that map the response and callers that unwrap a page.
          action(async () => Object.assign([], { content: [], items: [] })),
      },
    );
  }
}

/**
 * The quest page, so the row anchors have something to resolve against. The
 * real routers are not mounted: the table only needs the one route name
 * and its shape.
 */
class Routes {
  quest = $page({
    name: "projectQuest",
    path: "/quests/:shortId",
    component: () => null,
  });

  // The toolbar's Agent Prompts entry links the run to the list itself.
  quests = $page({
    name: "projectQuests",
    path: "/quests",
    component: () => null,
  });

  // The Epic column anchors here. ⚠️ The param is `epicNumber` and the path
  // takes the epic's per-project NUMBER, which is the whole point of the
  // column resolving the id rather than printing it.
  epic = $page({
    name: "projectEpic",
    path: "/epics/:epicNumber",
    component: () => null,
  });
}

/**
 * The Quests table's own create control (feedback #2060): a minimal "+" in
 * the toolbar, next to the utility icons (#Q6231), opening the same sheet
 * the header's create button opens. The new quest has to show up in the
 * list without leaving it, which is the opposite of what the sheet does on
 * its own (it navigates to the quest it just made).
 */
describe("ProjectQuestsTable - toolbar create action and bulk bar", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    // The create sheet mounts a segmented control that measures itself with
    // a ResizeObserver jsdom does not have.
    globalThis.ResizeObserver ??= class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  });

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
    // DataTable persists its visible-column set per `persistenceKey`, and
    // writes it on every mount. Without this, the set one test seeds is the
    // set the next one renders with.
    window.localStorage.clear();
  });

  // Before each rather than after: the table flushes its pending save when
  // it unmounts, which is after this file's `afterEach`.
  beforeEach(() => {
    FakeLinkProvider.preferences = {};
  });

  const mount = async (
    initial?: QuestResource[],
    project: unknown = projectFixture(),
  ) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      // Before the modules that reach for it: `AlephaReactRouter`
      // instantiates `LinkProvider`, and a substitution after that is too
      // late.
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(Routes);
    // The real catalogue, so the button is found by the words a reader
    // sees rather than by a key.
    alepha.inject(I18n);
    alepha.inject(PlanI18n);
    // Work registers the reference and agent prompt kinds (#E75, #Q2624).
    alepha.inject(WorkShell);
    // Core's pins slot (#E175), read by the page's robot button.
    alepha.inject(PinnedPromptsSlot);
    await alepha.start();
    if (initial) {
      alepha.inject(FakeLinkProvider).quests = initial;
    }
    await alepha.inject(I18nProvider).setLang("en");
    // The atom validates against `projectResourceSchema`, so this is the
    // whole required shape, not a convenient subset.
    alepha.store.set(currentProjectAtom, project as never);
    // One area, so the create form has something to pick: `area` is
    // required and the form seeds nothing when no quest is being edited.
    alepha.store.set(currentAreasAtom, [
      {
        id: 1,
        projectId: 1,
        name: "General",
        description: "",
        createdAt: "2026-08-26T10:00:00.000Z",
        updatedAt: "2026-08-26T10:00:00.000Z",
        questCount: 0,
        openQuestCount: 0,
        recentQuests: [],
      },
    ] as never);
    // Two releases, so the release filter renders: it is gated on the project
    // HAVING releases, not on the option list being non-empty - "No release"
    // is always in that list and would otherwise show the filter to a project
    // with nothing to filter by.
    const aRelease = (id: number, number: number, tag: string) => ({
      id,
      projectId: 1,
      number,
      tag,
      title: tag,
      description: "",
      createdAt: "2026-08-26T10:00:00.000Z",
      updatedAt: "2026-08-26T10:00:00.000Z",
      progress: { completed: 0, inProgress: 0, shelved: 0, total: 0 },
    });
    alepha.store.set(currentReleasesAtom, [
      aRelease(7, 1, "0.28.0"),
      aRelease(8, 2, "0.29.0"),
    ]);
    // ⚠️ `id` and `number` are deliberately far apart. The Epic column reads
    // `quests.epicId` (42) and must render and link the `number` (7); with
    // the two equal, printing the raw id would pass every assertion.
    alepha.store.set(currentEpicsAtom, [
      { id: 42, number: 7, title: "Epic Workflow", status: "draft" },
    ]);

    const view = render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <Toaster visibleToasts={20} />
          <ActionErrorToaster />
          <ProjectQuestsTable />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
    await view.findByRole("link", { name: /^#Q1 - / });
    return { view, links: alepha.inject(FakeLinkProvider) };
  };

  it("renders New quest as a minimal '+' in the toolbar", async () => {
    const { view } = await mount();

    const button = screen.getByRole("button", { name: "New quest" });
    // The look of the icons beside it: the label is the accessible name and
    // the tooltip, never text on the button.
    expect(button.textContent).toBe("");
    expect(button.querySelector("svg.lucide-plus")).not.toBeNull();
    expect(button.className).not.toContain("bg-primary");
    // The divider the table draws between its actions and the utility
    // icons, which only exists once there is an action to divide from.
    expect(
      view.container.querySelector("span[aria-hidden].w-px.bg-border"),
    ).not.toBeNull();
  });

  it("opens the create sheet, and the created quest lands in the list without leaving it", async () => {
    const { view, links } = await mount();
    const fetchesBefore = links.fetches;

    fireEvent.click(screen.getByRole("button", { name: "New quest" }));

    const sheet = await view.findByRole("dialog");
    expect(sheet.textContent).toContain("New quest");

    const title = await waitFor(() => {
      const input = sheet.querySelector<HTMLInputElement>(
        'input[name="title"]',
      );
      expect(input).not.toBeNull();
      return input!;
    });
    fireEvent.change(title, { target: { value: "Quest from the toolbar" } });
    // The area combobox: open it and take the one option. Its popup is a
    // portal, so the option is found on the document, not in the sheet.
    const area = within(sheet).getAllByRole("combobox")[0]!;
    fireEvent.keyDown(area, { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("option", { name: /General/ }));
    fireEvent.click(screen.getByRole("button", { name: "Create quest" }));

    await waitFor(() =>
      expect(links.created).toEqual(["Quest from the toolbar"]),
    );
    // The sheet closes, the list refetches, and the row is there: no
    // navigation to the quest's own page.
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    await view.findByRole("link", { name: "#Q2 - Quest from the toolbar" });
    expect(links.fetches).toBeGreaterThan(fetchesBefore);
    expect(
      alepha!.store.get("alepha.react.router.state") as
        | { name?: string }
        | undefined,
    ).not.toMatchObject({ name: "projectQuest" });
  });
  /**
   * The bulk bar's Shelve and Unshelve (feedback #2063): each is offered
   * only for a selection it can act on, and a mixed selection gets both.
   * Hidden rather than disabled, the way the `Unshelve` row action only
   * exists on shelved rows.
   */
  // The row's accessible name is its cells run together, starting with the
  // checkbox's own "Select row" and the status dot's label (#Q4588); the
  // checkbox itself is only "Select row".
  const selectRow = (shortId: number) => {
    const row = screen.getByRole("row", {
      name: new RegExp(`^Select row [^#]*- #Q${shortId} `),
    });
    fireEvent.click(within(row).getByRole("checkbox"));
  };

  const shelved = () => screen.queryByRole("button", { name: "Shelve" });
  const unshelved = () => screen.queryByRole("button", { name: "Unshelve" });

  const mixed = () => [
    questOf(1, "Open quest"),
    questOf(2, "Parked quest", true),
  ];

  it("offers Shelve and not Unshelve when nothing selected is shelved", async () => {
    await mount(mixed());

    selectRow(1);

    await waitFor(() => expect(shelved()).not.toBeNull());
    expect(unshelved()).toBeNull();
  });

  it("offers Unshelve and not Shelve when everything selected is shelved", async () => {
    await mount(mixed());

    selectRow(2);

    await waitFor(() => expect(unshelved()).not.toBeNull());
    expect(shelved()).toBeNull();
  });

  it("offers both for a mixed selection", async () => {
    await mount(mixed());

    selectRow(1);
    selectRow(2);

    await waitFor(() => expect(shelved()).not.toBeNull());
    expect(unshelved()).not.toBeNull();
    // The third action does not depend on the selection.
    expect(screen.getByRole("button", { name: "Release" })).toBeTruthy();
  });

  it("places Shelve and Unshelve immediately before Delete and uses Play for Mark as ready (#Q5008)", async () => {
    const draft = {
      ...questOf(1, "Draft quest"),
      draftAt: "2026-09-02T10:00:00.000Z",
      metadata: { ...questOf(1, "Draft quest").metadata, status: "draft" },
    } as QuestResource;
    const shelvedDraft = {
      ...questOf(2, "Shelved draft", true),
      draftAt: "2026-09-02T10:00:00.000Z",
      metadata: {
        ...questOf(2, "Shelved draft", true).metadata,
        status: "draft",
      },
    } as QuestResource;
    await mount([draft, shelvedDraft]);

    selectRow(1);
    selectRow(2);

    const markReadyBtn = await screen.findByRole("button", {
      name: "Mark as ready",
    });
    expect(markReadyBtn.textContent).toBe("");
    expect(markReadyBtn.querySelector("svg.lucide-play")).not.toBeNull();

    // Every button inside the floating bulk bar pill, in rendered order.
    const pill = markReadyBtn.closest("div");
    expect(pill).not.toBeNull();
    const names = within(pill!)
      .getAllByRole("button")
      .map((button) => button.getAttribute("aria-label"));

    const shelveIndex = names.indexOf("Shelve");
    const unshelveIndex = names.indexOf("Unshelve");
    const deleteIndex = names.indexOf("Delete");
    expect(names[0]).toBe("Mark as ready");
    expect(shelveIndex).toBeGreaterThan(-1);
    expect(unshelveIndex).toBe(shelveIndex + 1);
    expect(deleteIndex).toBe(unshelveIndex + 1);
    expect(names.slice(0, deleteIndex + 1)).toEqual([
      "Mark as ready",
      "Release",
      "Assign",
      "Epic",
      "Export",
      "Copy ID",
      "Shelve",
      "Unshelve",
      "Delete",
    ]);
  });

  describe("Copy ID (#Q5524)", () => {
    it("copies a single selected quest reference with toast feedback and keeps selection", async ({
      expect,
    }) => {
      const copied: string[] = [];
      const originalClipboard = navigator.clipboard;
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async (text: string) => {
            copied.push(text);
          },
        },
      });
      onTestFinished(() => {
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: originalClipboard,
        });
      });

      await mount([
        questOf(1, "Anchor quest"),
        questOf(4049, "First quest"),
        questOf(4042, "Second quest"),
      ]);
      selectRow(4049);

      fireEvent.click(await screen.findByRole("button", { name: "Copy ID" }));

      await waitFor(() => expect(copied).toEqual(["#Q4049"]));
      expect(await screen.findByText("Copied #Q4049")).toBeTruthy();
      expect(screen.getByText("1 selected")).toBeTruthy();
    });

    it("copies multiple selected quest references joined by ', ' and keeps selection", async ({
      expect,
    }) => {
      const copied: string[] = [];
      const originalClipboard = navigator.clipboard;
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async (text: string) => {
            copied.push(text);
          },
        },
      });
      onTestFinished(() => {
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: originalClipboard,
        });
      });

      await mount([
        questOf(1, "Anchor quest"),
        questOf(4049, "First quest"),
        questOf(4042, "Second quest"),
      ]);
      selectRow(4049);
      selectRow(4042);

      fireEvent.click(await screen.findByRole("button", { name: "Copy ID" }));

      await waitFor(() => expect(copied).toEqual(["#Q4049, #Q4042"]));
      expect(await screen.findByText("Copied #Q4049, #Q4042")).toBeTruthy();
      expect(screen.getByText("2 selected")).toBeTruthy();
    });
  });

  describe("Assign and Epic (#Q3714)", () => {
    const assignedQuest = (id: number, title: string) => ({
      ...questOf(id, title),
      acceptedBy: "00000000-0000-4000-8000-0000000000bb",
    });

    it("offers Assign only while no selected quest has an assignee", async () => {
      await mount([questOf(1, "Free"), assignedQuest(2, "Taken")]);
      const assign = () => screen.queryByRole("button", { name: /^Assign/ });

      selectRow(1);
      await waitFor(() => expect(assign()).not.toBeNull());
      // An assigned row's name starts with its assignee's avatar, not its
      // reference: found by its title.
      const taken = screen.getByRole("row", { name: /Taken/ });
      fireEvent.click(within(taken).getByRole("checkbox"));
      await waitFor(() => expect(assign()).toBeNull());
    });

    it("offers Epic only while no selected quest is in an epic", async () => {
      await mount([questOf(1, "Loose"), questOf(2, "Filed", false, 42)]);
      const create = () => screen.queryByRole("button", { name: "Epic" });

      selectRow(1);
      await waitFor(() => expect(create()).not.toBeNull());
      selectRow(2);
      await waitFor(() => expect(create()).toBeNull());
    });

    it("assigns the selection to the member picked, and counts a refused row", async () => {
      const { links } = await mount([
        questOf(1, "One"),
        questOf(2, "Two"),
        questOf(3, "Three"),
      ]);
      selectRow(1);
      selectRow(2);
      selectRow(3);
      fireEvent.click(await screen.findByRole("button", { name: /^Assign/ }));
      fireEvent.click(await screen.findByRole("menuitem", { name: "ana" }));

      await waitFor(() =>
        expect(links.assigned.map(([id]) => id).sort((a, b) => a - b)).toEqual([
          1, 3,
        ]),
      );
      expect(
        await screen.findByText(
          "1 could not be updated. 2 assigned to ana, not started.",
        ),
      ).toBeTruthy();
    });

    it("creates a draft epic from a title and files the selection under it", async () => {
      const { links } = await mount([questOf(1, "One"), questOf(2, "Two")]);
      selectRow(1);
      selectRow(2);
      fireEvent.click(await screen.findByRole("button", { name: "Epic" }));
      const dialog = await waitFor(() => {
        const found = document.querySelector<HTMLElement>(
          "[role=dialog],[role=alertdialog]",
        );
        expect(found).not.toBeNull();
        return found!;
      });
      fireEvent.change(within(dialog).getByRole("textbox"), {
        target: { value: "Bulk triage" },
      });
      fireEvent.click(within(dialog).getByRole("button", { name: "Confirm" }));

      await waitFor(() =>
        expect(links.attached.sort((a, b) => a - b)).toEqual([1, 2]),
      );
      expect(links.epics).toEqual(["Bulk triage"]);
      expect(
        await screen.findByText("Epic E12 created as a draft, with 2 quests."),
      ).toBeTruthy();
    });
  });

  describe("the presets' badges (#Q4607)", () => {
    const badge = (key: string) =>
      document.querySelector(
        `[data-preset="${key}"] [data-slot="data-table-preset-count"]`,
      )?.textContent ?? null;

    it("count again after a bulk Shelve, with no focus change", async () => {
      await mount([questOf(1, "One"), questOf(2, "Two"), questOf(3, "Three")]);
      await waitFor(() => expect(badge("open")).toBe("3"));

      selectRow(1);
      selectRow(2);
      fireEvent.click(await screen.findByRole("button", { name: "Shelve" }));

      await waitFor(() => expect(badge("open")).toBe("1"));
    });

    it("count again after a bulk Assign, with no focus change", async () => {
      await mount([questOf(1, "One"), questOf(3, "Three")]);
      await waitFor(() => expect(badge("open")).toBe("2"));
      expect(badge("mine")).toBeNull();

      selectRow(1);
      selectRow(3);
      fireEvent.click(await screen.findByRole("button", { name: /^Assign/ }));
      fireEvent.click(await screen.findByRole("menuitem", { name: "ana" }));

      await waitFor(() => expect(badge("mine")).toBe("2"));
    });
  });

  /**
   * "What is still unassigned" is the question a release planner asks most,
   * and every option being a release left it unanswerable (#1700). The
   * option leads the list rather than trailing it: it is the one people
   * reach for, and it is not a release.
   */
  it("leads the release filter with No release", async () => {
    const { view } = await mount();

    // The bar starts with the search box alone (#Q2310): Release is added
    // from the Filter menu, and adding it opens its list.
    fireEvent.keyDown(view.getByRole("button", { name: "Filter" }), {
      key: "ArrowDown",
    });
    fireEvent.click(await view.findByRole("menuitem", { name: /Release/ }));

    const options = await waitFor(() => {
      const found = view.baseElement.querySelectorAll('[role="option"]');
      if (found.length === 0) throw new Error("not open yet");
      return [...found].map((option) => option.textContent);
    });

    expect(options[0]).toContain("None");
    expect(options.join(" ")).toContain("0.28.0");
  });

  /**
   * Draft (#E178): a choice of the Status filter, which the default view
   * leaves out on the server, and a row of its own look.
   */
  describe("drafts", () => {
    it("offers Draft first in the Status filter, and sends it", async () => {
      const { view, links } = await mount();

      fireEvent.keyDown(await view.findByRole("button", { name: "Filter" }), {
        key: "ArrowDown",
      });
      fireEvent.click(await view.findByRole("menuitem", { name: /^Status/ }));
      const options = await waitFor(() => {
        const found = view.baseElement.querySelectorAll('[role="option"]');
        if (found.length === 0) throw new Error("not open yet");
        return [...found] as HTMLElement[];
      });

      expect(options[0]?.textContent).toContain("Draft");
      fireEvent.click(options[0] as HTMLElement);
      await waitFor(() => expect(links.queries.at(-1)?.status).toBe("draft"));
    });

    it("names a draft row's status, which To do does not share", async () => {
      const draft = {
        ...questOf(2, "Sketch"),
        draftAt: "2026-09-02T10:00:00.000Z",
        metadata: { ...questOf(2, "Sketch").metadata, status: "draft" },
      } as QuestResource;
      const { view } = await mount([questOf(1, "Existing quest"), draft]);

      const dot = await view.findByTestId("quest-status-dot-2");
      expect(dot.getAttribute("aria-label")).toBe("Draft");
      expect(
        view.getByTestId("quest-status-dot-1").getAttribute("aria-label"),
      ).toBe("To do");
    });

    it("marks an on-hold row with a pause sign, not a dot (#Q4613)", async () => {
      const held = {
        ...questOf(2, "Waiting"),
        heldAt: "2026-09-02T10:00:00.000Z",
        metadata: { ...questOf(2, "Waiting").metadata, status: "on_hold" },
      } as QuestResource;
      const { view } = await mount([questOf(1, "Existing quest"), held]);

      const mark = await view.findByTestId("quest-status-dot-2");
      expect(mark.getAttribute("aria-label")).toBe("On hold");
      // Two bars, told apart from every round dot without its colour.
      expect(mark.children).toHaveLength(2);
      expect(mark.className).not.toContain("rounded-full");
      expect(view.getByTestId("quest-status-dot-1").children).toHaveLength(0);
    });

    it("says the status in a Tooltip on hover, not in a native title (#Q4588)", async () => {
      const { view } = await mount([questOf(1, "Existing quest")]);

      // The dot is the tooltip's trigger. Base UI mounts the content only
      // once it opens, which jsdom does not carry it to, so the wiring is
      // what is asserted, as for the epic column's number.
      const dot = await view.findByTestId("quest-status-dot-1");
      expect(dot.getAttribute("data-slot")).toBe("tooltip-trigger");
      expect(dot.hasAttribute("title")).toBe(false);
      expect(view.getByRole("img", { name: "To do" })).toBe(dot);
    });

    it("adds why a quest is held under On hold, as plain text (#Q6517)", async () => {
      const heldQuest = (id: number, heldReason?: string) =>
        ({
          ...questOf(id, `Held ${id}`),
          heldAt: "2026-09-02T10:00:00.000Z",
          metadata: {
            ...questOf(id, "").metadata,
            status: "on_hold",
            heldReason,
          },
        }) as QuestResource;
      const { view } = await mount([
        heldQuest(1, "#Q6507 waits for **1.8.0**\n\n- see [[#Q12]]"),
        heldQuest(2),
      ]);
      const tooltip = () =>
        document.querySelector('[data-slot="tooltip-content"]')?.textContent;

      // Focus opens it at once, where a hover waits for its delay.
      const known = await view.findByTestId("quest-status-dot-1");
      fireEvent.focus(known);
      await waitFor(() => {
        expect(tooltip()).toBe("On hold#Q6507 waits for 1.8.0\n- see #Q12");
      });
      expect(view.getByTestId("quest-held-reason-1").textContent).toBe(
        "#Q6507 waits for 1.8.0\n- see #Q12",
      );
      fireEvent.blur(known);

      fireEvent.focus(view.getByTestId("quest-status-dot-2"));
      await waitFor(() => expect(tooltip()).toBe("On hold"));
      expect(view.queryByTestId("quest-held-reason-2")).toBeNull();
    });

    it("renders landing with its own cyan tone distinct from To do / Ready (#Q5488)", async () => {
      expect(STATUS_TONE.landing).toBe("cyan");
      expect(STATUS_TONE.landing).not.toBe(STATUS_TONE.ready);
      expect(QUEST_STATUS_TONE.landing).toBe("cyan");
      expect(QUEST_STATUS_TONE.landing).not.toBe(QUEST_STATUS_TONE.todo);

      const landing = {
        ...questOf(2, "Waiting to merge"),
        completedAt: "2026-09-02T10:00:00.000Z",
        landingAt: "2026-09-02T10:00:00.000Z",
        metadata: {
          ...questOf(2, "Waiting to merge").metadata,
          status: "landing",
        },
      } as QuestResource;
      const { view } = await mount([questOf(1, "Ready work"), landing]);

      const todoDot = await view.findByTestId("quest-status-dot-1");
      const landingDot = await view.findByTestId("quest-status-dot-2");
      expect(landingDot.getAttribute("aria-label")).toBe("Landing");
      expect(landingDot.className).toContain("border-cyan-500");
      expect(todoDot.className).toContain("bg-blue-500");
    });

    const draftOf = (
      id: number,
      title: string,
      epicId?: number,
      shelved = false,
    ) =>
      ({
        ...questOf(id, title, shelved, epicId),
        draftAt: "2026-09-02T10:00:00.000Z",
        metadata: { ...questOf(id, title).metadata, status: "draft" },
      }) as QuestResource;
    const markReady = () =>
      screen.queryByRole("button", { name: /^Mark as ready/ });

    it("offers Mark as ready only while every selected quest is a draft (#Q4592)", async () => {
      await mount([draftOf(1, "Sketch"), questOf(2, "Ready")]);

      selectRow(1);
      await waitFor(() => expect(markReady()).not.toBeNull());
      selectRow(2);
      await waitFor(() => expect(markReady()).toBeNull());
    });

    it("does not offer Mark as ready on drafts their epic holds alone (#Q4592)", async () => {
      await mount([draftOf(1, "Epic draft", 42), draftOf(2, "Other", 42)]);

      selectRow(1);
      selectRow(2);
      await waitFor(() =>
        expect(
          screen.queryByRole("button", { name: /^Shelve/ }),
        ).not.toBeNull(),
      );
      expect(markReady()).toBeNull();
    });

    it("does not offer Mark as ready on a shelved draft, which the server refuses (#Q4592)", async () => {
      await mount([draftOf(1, "Set aside", undefined, true)]);

      selectRow(1);
      await waitFor(() =>
        expect(
          screen.queryByRole("button", { name: "Unshelve" }),
        ).not.toBeNull(),
      );
      expect(markReady()).toBeNull();
    });

    it("marks the loose drafts ready, skips the epic's and the shelved, and counts a refusal (#Q4592)", async () => {
      const { links } = await mount([
        draftOf(1, "One"),
        draftOf(2, "Two", 42),
        draftOf(3, "Three"),
        draftOf(4, "Four"),
        draftOf(5, "Five", undefined, true),
      ]);
      for (const id of [1, 2, 3, 4, 5]) selectRow(id);
      fireEvent.click(await waitFor(() => markReady()!));

      await waitFor(() =>
        expect([...links.readied].sort((a, b) => a - b)).toEqual([1, 4]),
      );
      expect(
        await screen.findByText(
          "1 could not be updated. 2 marked ready. 2 skipped: their epic decides, or they are shelved.",
        ),
      ).toBeTruthy();
    });

    it("offers Assign on a selection with a draft in it, which stays a draft (#E196)", async () => {
      const draft = {
        ...questOf(2, "Sketch"),
        draftAt: "2026-09-02T10:00:00.000Z",
        metadata: { ...questOf(2, "Sketch").metadata, status: "draft" },
      } as QuestResource;
      await mount([questOf(1, "Ready"), draft]);
      const assign = () => screen.queryByRole("button", { name: /^Assign/ });

      selectRow(1);
      selectRow(2);
      await waitFor(() => expect(assign()).not.toBeNull());
    });
  });

  /**
   * The Epic filter (#Q3270): optional, led by "None" (#Q3415), several at once.
   */
  describe("the Epic filter", () => {
    const openAddMenu = (view: Awaited<ReturnType<typeof mount>>["view"]) =>
      fireEvent.keyDown(view.getByRole("button", { name: "Filter" }), {
        key: "ArrowDown",
      });

    const epicOptions = async (
      view: Awaited<ReturnType<typeof mount>>["view"],
    ) => {
      openAddMenu(view);
      fireEvent.click(await view.findByRole("menuitem", { name: /Epic/ }));
      return waitFor(() => {
        const found = view.baseElement.querySelectorAll('[role="option"]');
        if (found.length === 0) throw new Error("not open yet");
        return [...found] as HTMLElement[];
      });
    };

    it("leads with None, then each epic by its number and title", async () => {
      const { view } = await mount();

      const options = await epicOptions(view);

      expect(options.map((option) => option.textContent)).toEqual([
        expect.stringContaining("None"),
        expect.stringContaining("#E7 - Epic Workflow"),
      ]);
    });

    it("sends None and an epic as one list", async () => {
      const { view, links } = await mount();

      const [none, epic] = await epicOptions(view);
      fireEvent.click(none);
      fireEvent.click(epic);

      // The epic by its id (42), which is what the column holds, not by the
      // number (7) the option shows.
      await waitFor(() => expect(links.queries.at(-1)?.epicId).toBe("none,42"));
    });

    it("is not offered when the project has epics off", async () => {
      const { view } = await mount(
        undefined,
        projectFixture({ options: { plan: { epics: false } } }),
      );

      openAddMenu(view);
      await view.findByRole("menuitem", { name: /Release/ });

      expect(view.queryByRole("menuitem", { name: /Epic/ })).toBeNull();
    });
  });

  /**
   * A quest's agent job (#Q4350) is a second assignee (#Q4353): its agent
   * drawn in front of the member, linked and animated, no Job column, and
   * the assignee filter's "An agent" for the quests a job is working.
   */
  describe("the agent assignee", () => {
    const headerText = (view: Awaited<ReturnType<typeof mount>>["view"]) =>
      [...view.container.querySelectorAll("thead th")]
        .map((th) => th.textContent?.trim())
        .filter(Boolean);
    const jobId = "0b3c6a2e-1d4f-4a8b-9c7d-2e5f6a7b8c9d";
    const building = (agentName?: string, id = 1) =>
      ({
        ...questOf(id, `Built by a job ${id}`),
        acceptedAt: "2026-09-02T10:30:00.000Z",
        acceptedBy: "5a1d2c3b-4e5f-4a6b-8c7d-9e0f1a2b3c4d",
        agentJobId: jobId,
        agentName,
      }) as QuestResource;

    it("draws the job's agent icon in front of the member, linked to the job, without a pulse or a title (#Q4410)", async () => {
      const { view } = await mount([building("claude"), questOf(2, "By hand")]);
      const links = await view.findAllByTestId("quest-agent-job");
      expect(links).toHaveLength(1);
      expect(links[0]?.getAttribute("href")).toContain(`/jobs/${jobId}`);
      expect(links[0]?.getAttribute("aria-label")).toMatch(
        /^Claude Code, job 0b3c6a2e, working for /,
      );
      const avatar = within(links[0] as HTMLElement).getByTestId(
        "agent-avatar",
      );
      expect(avatar.getAttribute("data-agent")).toBe("claude");
      expect(avatar.getAttribute("class")).not.toContain("animate-pulse");
      expect(links[0]?.getAttribute("title")).toBeNull();
      // Running: in colour.
      await waitFor(() =>
        expect(links[0]?.getAttribute("data-ended")).toBeNull(),
      );
      expect(avatar.getAttribute("class")).not.toContain("grayscale");
      // The member stays, behind it, in the same cell.
      const pair = view.getByTestId("quest-assignee");
      expect(pair.children).toHaveLength(2);
    });

    it("draws the bot the job runs as, its card naming the agent CLI (#Q5917)", async () => {
      const { view } = await mount([
        {
          ...building("claude"),
          agentBot: { handle: "worker", name: "Worker", sprite: "worker" },
        } as QuestResource,
      ]);
      const link = await view.findByTestId("quest-agent-job");
      expect(link.getAttribute("aria-label")).toMatch(/^Worker, job 0b3c6a2e/);
      expect(within(link).queryByTestId("agent-avatar")).toBeNull();
      expect(within(link).getByTestId("bot-avatar")).toBeTruthy();
      fireEvent.mouseEnter(link);
      fireEvent.pointerEnter(link);
      fireEvent.focus(link);
      const card = await screen.findByTestId("quest-agent-card");
      expect(card.textContent).toContain("Worker");
      expect(card.textContent).toContain("Claude Code, Job 0b3c6a2e");
    });

    it("opens a hover card naming the agent, the job and its state, with a notice and a grey avatar once the job ended (#Q4410)", async () => {
      // Ended for the whole case: the card reads the job again when it
      // opens (#Q4434).
      FakeLinkProvider.jobStatus = "succeeded";
      onTestFinished(() => {
        FakeLinkProvider.jobStatus = "running";
      });
      const { view } = await mount([building("claude")]);
      const link = await view.findByTestId("quest-agent-job");
      await waitFor(() => expect(link.getAttribute("data-ended")).toBe("true"));
      expect(
        within(link).getByTestId("agent-avatar").getAttribute("class"),
      ).toContain("grayscale");
      fireEvent.mouseEnter(link);
      fireEvent.pointerEnter(link);
      fireEvent.focus(link);
      const card = await screen.findByTestId("quest-agent-card");
      expect(card.textContent).toContain("Claude Code");
      expect(card.textContent).toContain("Job 0b3c6a2e");
      expect(
        within(card).getByTestId("quest-agent-card-status").textContent,
      ).toBe("Ended");
      expect(
        within(card).getByTestId("quest-agent-card-ended").textContent,
      ).toContain("This job has ended");
    });

    const rest = (link: HTMLElement) => {
      fireEvent.mouseEnter(link);
      fireEvent.pointerEnter(link);
      fireEvent.focus(link);
    };
    const leave = (link: HTMLElement) => {
      fireEvent.pointerLeave(link);
      fireEvent.mouseLeave(link);
      fireEvent.blur(link);
    };

    it("reads the job once for a sweep over the column, and again once the answer is old (#Q6857)", async () => {
      const { view, links } = await mount(
        [1, 2, 3, 4, 5, 6, 7].map((id) => building("claude", id)),
      );
      const avatars = await view.findAllByTestId("quest-agent-job");
      expect(avatars).toHaveLength(7);
      await waitFor(() => expect(links.jobReads).toEqual([[jobId]]));
      // The sweep takes seconds: the answer must not age on a loaded machine.
      const time = alepha!.inject(DateTimeProvider);
      time.pause();
      for (const avatar of avatars) {
        rest(avatar);
        await screen.findByTestId("quest-agent-card");
        leave(avatar);
        await waitFor(() =>
          expect(screen.queryByTestId("quest-agent-card")).toBeNull(),
        );
      }
      expect(links.jobReads).toHaveLength(1);

      // Older than a few seconds: the card that opens reads the job again.
      await time.travel([10, "seconds"]);
      rest(avatars[3] as HTMLElement);
      await waitFor(() => expect(links.jobReads).toHaveLength(2));
    });

    it("reads the jobs of a page in one request, however many they are (#Q6857)", async () => {
      const ids = [1, 2, 3, 4, 5, 6, 7].map(
        (it) => `0b3c6a2e-1d4f-4a8b-9c7d-2e5f6a7b8c0${it}`,
      );
      const { view, links } = await mount(
        ids.map((id, index) => ({
          ...building("claude", index + 1),
          agentJobId: id,
        })),
      );
      await view.findAllByTestId("quest-agent-job");
      await waitFor(() => expect(links.jobReads).toHaveLength(1));
      expect([...(links.jobReads[0] ?? [])].sort()).toEqual(ids);
    });

    it("keeps an open card on a running job live, and turns the avatar grey once it ended (#Q4434, #Q6857)", async () => {
      onTestFinished(() => {
        FakeLinkProvider.jobStatus = "running";
      });
      const { view, links } = await mount([
        building("claude"),
        building("claude", 2),
      ]);
      const avatars = await view.findAllByTestId("quest-agent-job");
      await waitFor(() => expect(links.jobReads).toHaveLength(1));
      // The second row: the first one's read is the answer it opens on.
      rest(avatars[1] as HTMLElement);
      const card = await screen.findByTestId("quest-agent-card");
      await waitFor(() =>
        expect(
          within(card).getByTestId("quest-agent-card-status").textContent,
        ).toBe("Running"),
      );
      expect(links.jobReads).toHaveLength(1);

      const time = alepha!.inject(DateTimeProvider);
      time.pause();
      FakeLinkProvider.jobStatus = "succeeded";
      await time.travel([3, "seconds"]);
      await waitFor(() =>
        expect(avatars[1]?.getAttribute("data-ended")).toBe("true"),
      );
      expect(avatars[0]?.getAttribute("data-ended")).toBe("true");
      // Ended: nothing left to follow.
      const reads = links.jobReads.length;
      await time.travel([10, "seconds"]);
      expect(links.jobReads).toHaveLength(reads);
    });

    it("falls back to the robot for an agent with no known icon", async () => {
      const { view } = await mount([building("aider"), building(undefined, 2)]);
      const links = await view.findAllByTestId("quest-agent-job");
      expect(links).toHaveLength(2);
      for (const link of links) {
        expect(within(link).getByTestId("agent-avatar-robot")).toBeTruthy();
      }
      expect(links.map((it) => it.getAttribute("aria-label"))).toEqual(
        expect.arrayContaining([
          expect.stringMatching(/^aider, job /),
          expect.stringMatching(/^An agent, job /),
        ]),
      );
    });

    it("has no Job column, even in a saved view that names it", async () => {
      window.localStorage.setItem(
        "lor.board.1.columns",
        JSON.stringify(["title", "job", "assignedTo"]),
      );
      const { view } = await mount([building("claude")]);
      await view.findByTestId("quest-agent-job");
      expect(headerText(view)).not.toContain("Job");
    });

    it("filters on the quests an agent works, from the assignee filter", async () => {
      const { view, links } = await mount([building("claude")]);
      fireEvent.keyDown(await view.findByRole("button", { name: "Filter" }), {
        key: "ArrowDown",
      });
      expect(view.queryByRole("menuitem", { name: /^Job/ })).toBeNull();
      fireEvent.click(await view.findByRole("menuitem", { name: /Assignee/ }));
      fireEvent.click(await view.findByRole("option", { name: /An agent/ }));
      await waitFor(() => expect(links.queries.at(-1)?.assignee).toBe("agent"));
    });
  });

  /**
   * The Epic column (feedback #2088). It starts hidden, so these seed the
   * persisted column set rather than driving the picker's popover: the
   * question here is what the cell renders, and the picker has its own
   * coverage in `@alepha/ui`.
   */
  describe("the Epic column", () => {
    const showEpicColumn = () =>
      window.localStorage.setItem(
        "lor.board.1.columns",
        JSON.stringify(["title", "epicId"]),
      );

    /**
     * The first row's Epic cell, located by the header's own position rather
     * than by a hardcoded index: the table prepends a checkbox column
     * whenever `bulkActions` is passed, which this table does, so the count
     * moves with a change nothing here is about.
     */
    const epicCell = (view: Awaited<ReturnType<typeof mount>>["view"]) => {
      const headers = [...view.container.querySelectorAll("thead th")];
      const index = headers.findIndex(
        (th) => th.textContent?.trim() === "Epic",
      );
      expect(index).toBeGreaterThanOrEqual(0);
      return view.container
        .querySelectorAll("tbody tr")[0]!
        .querySelectorAll("td")[index]!;
    };

    it("renders the epic's number and links to it, never the raw epicId", async () => {
      showEpicColumn();
      const { view } = await mount([questOf(1, "Filed quest", false, 42)]);

      const link = within(epicCell(view)).getByRole("link");
      // `#7`, the per-project number. `#42` would be the database id: a
      // number nobody recognises, pointing at a different epic or at none.
      expect(link.textContent).toContain("#E7");
      expect(link.textContent).not.toContain("42");
      expect(link.getAttribute("href")).toBe("/epics/7");
    });

    it("wires the number as a tooltip trigger, where a hover reaches the title", async () => {
      showEpicColumn();
      const { view } = await mount([questOf(1, "Filed quest", false, 42)]);

      // Base UI mounts the content only once the tooltip opens, and jsdom
      // does not carry it there, so what is asserted is the WIRING - the
      // same limit `QuestViewRailCommits.browser.spec.tsx` records for the
      // commit sha. That the title itself reaches the panel is the tooltip
      // component's own contract, not this column's.
      const trigger = epicCell(view).querySelector(
        '[data-slot="tooltip-trigger"]',
      );
      expect(trigger).not.toBeNull();
      expect(trigger?.textContent).toContain("#E7");
    });

    it("shows a muted dash when the quest has no epic", async () => {
      showEpicColumn();
      const { view } = await mount([questOf(1, "Loose quest")]);

      const cell = epicCell(view);
      expect(within(cell).queryByRole("link")).toBeNull();
      expect(cell.textContent).toBe("-");
    });
  });

  /**
   * Column ORDER (#1871), on the table the quest names as the first adopter:
   * ten-plus columns and a `persistenceKey` it already uses for visibility.
   *
   * The order is a stored array, and the risk is not the menu - it is the
   * reconciliation. A stored order is a snapshot of the columns as they were
   * when somebody last dragged one, so it goes stale in both directions, and
   * a table that trusted it verbatim would drop a newly added column and try
   * to render a removed one.
   */
  describe("column order", () => {
    const headerText = (view: Awaited<ReturnType<typeof mount>>["view"]) =>
      [...view.container.querySelectorAll("thead th")]
        .map((th) => th.textContent?.trim())
        .filter(Boolean);

    it("renders the declared order when nothing is stored", async ({
      expect,
    }) => {
      const { view } = await mount([questOf(1, "Filed quest", false)]);

      await waitFor(() => expect(headerText(view).length).toBeGreaterThan(1));
      // Whatever the table declares first is what shows first: no stored
      // preference means no reordering at all.
      expect(headerText(view)[0]).toBeTruthy();
    });

    it("honours a stored order", async ({ expect }) => {
      // Seeded rather than dragged: a native HTML5 drag is not something
      // jsdom performs, and what is under test here is the read path.
      window.localStorage.setItem(
        "lor.board.1.columns",
        JSON.stringify(["title", "epicId"]),
      );
      window.localStorage.setItem(
        "lor.board.1.columnOrder",
        JSON.stringify(["epicId", "title"]),
      );

      const { view } = await mount([questOf(1, "Filed quest", false, 42)]);

      await waitFor(() => expect(headerText(view)).toContain("Epic"));
      const headers = headerText(view);
      // Epic is declared after the title and comes first here, which is the
      // whole feature.
      expect(headers.indexOf("Epic")).toBeLessThan(
        headers.findIndex((label) => label?.includes("Quest")),
      );
    });

    /**
     * ⚠️ The case that would fail silently. A stored order naming a column
     * that no longer exists must not render it, and one MISSING a column
     * added since must still show that column - otherwise upgrading the app
     * quietly removes a column for every reader who ever touched the picker.
     */
    it("reconciles a stale stored order against the declared columns", async ({
      expect,
    }) => {
      window.localStorage.setItem(
        "lor.board.1.columns",
        JSON.stringify(["title", "epicId"]),
      );
      window.localStorage.setItem(
        "lor.board.1.columnOrder",
        // A column that was removed, and only one of the real ones - so the
        // rest have to be appended rather than lost.
        JSON.stringify(["columnFromAnOlderRelease", "epicId"]),
      );

      const { view } = await mount([questOf(1, "Filed quest", false, 42)]);

      await waitFor(() => expect(headerText(view)).toContain("Epic"));
      const headers = headerText(view);
      // The dead key rendered nothing...
      expect(headers).not.toContain("columnFromAnOlderRelease");
      // ...and the column the stored order never mentioned is still here.
      expect(headers.some((label) => label?.includes("Quest"))).toBe(true);
    });
  });
  /**
   * Setting the release from the row menu (#Q2098). The other half of the
   * same change lands on the Epics list; the rules both obey live in
   * `releaseRowMenu` and are pinned by `ProjectEpics.browser.spec.tsx`, so
   * what is guarded here is this table's wiring: the entry exists, and the
   * write it makes is the one the quest rail makes.
   */
  describe("the release submenu", () => {
    const openRowMenu = async () => {
      const row = screen.getByRole("link", { name: /^#Q1 - / }).closest("tr");
      expect(row).not.toBeNull();
      fireEvent.click(
        within(row!).getByRole("button", { name: "Open row actions" }),
      );
      return await waitFor(() => {
        const found = document.querySelectorAll('[role="menuitem"]');
        if (found.length === 0) throw new Error("not open yet");
        return [...found];
      });
    };

    /**
     * ⚠️ `menuitemcheckbox`, not `menuitem`: the children declare `checked`,
     * which is what marks the quest's current release. A query by
     * `menuitem` finds the group's trigger and nothing inside it.
     */
    const openReleases = async (items: Element[]) => {
      const trigger = items.find((item) =>
        item.textContent?.includes("Set Release"),
      );
      expect(trigger).toBeTruthy();
      fireEvent.click(trigger!);
      return await waitFor(() => {
        const found = [
          ...document.querySelectorAll('[role="menuitemcheckbox"]'),
        ];
        if (found.length === 0) throw new Error("submenu not open yet");
        return found;
      });
    };

    it("offers the project's open releases and No release", async () => {
      await mount();

      const entries = await openReleases(await openRowMenu());
      const labels = entries.map((entry) => entry.textContent ?? "").join(" ");
      expect(labels).toContain("0.28.0");
      expect(labels).toContain("0.29.0");
      expect(labels).toContain("None");
      // The quest is in none, so that is what is marked.
      const checked = entries.filter(
        (entry) => entry.getAttribute("aria-checked") === "true",
      );
      expect(checked).toHaveLength(1);
      expect(checked[0]?.textContent).toContain("None");
    });

    it("writes the release the same way the quest rail does", async () => {
      const { links } = await mount();

      const entries = await openReleases(await openRowMenu());
      fireEvent.click(
        entries.find((entry) => entry.textContent?.includes("0.29.0"))!,
      );

      await waitFor(() => expect(links.updates).toHaveLength(1));
      expect(links.updates[0]).toEqual({ releaseId: 8 });
    });

    /**
     * ⚠️ `null`, never an absent key. The endpoint reads a missing
     * `releaseId` as "leave the attachment alone", so a detach written as
     * `undefined` is a no-op that reports success.
     */
    it("detaches with an explicit null", async () => {
      const { links } = await mount();

      const entries = await openReleases(await openRowMenu());
      fireEvent.click(
        entries.find((entry) => entry.textContent?.includes("None"))!,
      );

      await waitFor(() => expect(links.updates).toHaveLength(1));
      expect(links.updates[0]).toEqual({ releaseId: null });
    });
  });
  /**
   * A row action runs `useQuestMutations` inside a `useAction` (#E59,
   * #Q2331). `DataTable` fires row actions without awaiting them, so a
   * refused delete used to be an unhandled rejection that said nothing; the
   * root listener now says why, exactly once, and the row stays.
   */
  describe("a refused row delete", () => {
    it("toasts exactly once, and keeps the row", async () => {
      await mount();
      const links = alepha!.inject(FakeLinkProvider);

      const row = screen.getByRole("link", { name: /^#Q1 - / }).closest("tr");
      fireEvent.click(
        within(row!).getByRole("button", { name: "Open row actions" }),
      );
      const remove = await waitFor(() => {
        const found = [...document.querySelectorAll('[role="menuitem"]')].find(
          (item) => item.textContent === "Delete quest",
        );
        if (!found) throw new Error("not open yet");
        return found;
      });
      fireEvent.click(remove);
      const confirm = await screen.findByRole("alertdialog");
      fireEvent.click(
        within(confirm).getAllByRole("button").at(-1) as HTMLElement,
      );

      // The delete is sent with the confirm: there is no Undo window.
      const message = "This quest is in a published release (spec)";
      await waitFor(() => expect(screen.getAllByText(message)).toHaveLength(1));
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(screen.getAllByText(message)).toHaveLength(1);
      expect(links.deletes).toBe(1);
      // The refusal puts the row back, and no "deleted" toast goes up.
      await waitFor(() =>
        expect(screen.getByRole("link", { name: /^#Q1 - / })).toBeTruthy(),
      );
      expect(screen.queryByText("#Q1 deleted")).toBeNull();
    });
  });
  describe("the assignee filter lists the members (#Q4820)", () => {
    const ana = "00000000-0000-4000-8000-0000000000aa";

    it("offers each member after You, Nobody and An agent, and sends the member's id", async () => {
      const { view, links } = await mount();
      fireEvent.keyDown(await view.findByRole("button", { name: "Filter" }), {
        key: "ArrowDown",
      });
      fireEvent.click(await view.findByRole("menuitem", { name: /Assignee/ }));
      const options = (await view.findAllByRole("option")).map((option) =>
        option.textContent?.trim(),
      );
      expect(options.slice(0, 3)).toEqual(["You", "Nobody", "An agent"]);
      // The member's avatar (its initials) stands before the name.
      expect(options[3]).toMatch(/ana$/);
      expect(options).toHaveLength(4);
      fireEvent.click(await view.findByRole("option", { name: /ana/ }));
      await waitFor(() => expect(links.queries.at(-1)?.assignee).toBe(ana));
      // Saved with the other filters, so it follows the reader.
      await waitFor(
        () =>
          expect(
            links.savedPreferences.some(
              ([, change]) =>
                (change as { set?: { filters?: { assignee?: string } } }).set
                  ?.filters?.assignee === ana,
            ),
          ).toBe(true),
        { timeout: 3000 },
      );
    });

    it("opens on a member saved in the filters, the first request carrying the id", async () => {
      FakeLinkProvider.preferences["lor.board.1"] = {
        filters: { assignee: ana },
      };
      const { links } = await mount();

      expect(links.queries[0]?.assignee).toBe(ana);
    });
  });

  /**
   * The table's state is the reader's preference on the server (#Q4417), not
   * this browser's: a phone opens the Quests list as the laptop left it.
   */
  describe("state saved in the user's preferences", () => {
    it("opens on the filters and sort saved on another device, with nothing in this browser", async () => {
      FakeLinkProvider.preferences["lor.board.1"] = {
        filters: { search: "from the laptop" },
        sort: { field: "title", direction: "desc" },
      };
      const { links } = await mount();

      // The very first request already carries them: the table did not
      // open on its defaults and then correct itself.
      expect(links.queries[0]?.search).toBe("from the laptop");
      expect(links.queries[0]?.sort).toBe("-title");
      expect(window.localStorage.length).toBe(0);
    });

    it("saves nothing when the reader only opens the table", async () => {
      const { links } = await mount();

      // Long enough for a debounced save to have gone out.
      await new Promise((resolve) => setTimeout(resolve, 700));
      expect(links.savedPreferences).toEqual([]);
    });

    it("opens on a change the last page never got to save, saves it, then forgets the copy", async () => {
      // The server holds the state before the change; the page that made it
      // reloaded before its debounced save went out.
      FakeLinkProvider.preferences["lor.board.1"] = {
        filters: { search: "before" },
      };
      window.localStorage.setItem(
        "lor.board.1.unsavedChange.closed",
        JSON.stringify({ set: { filters: { search: "after" } } }),
      );
      const { links } = await mount();

      expect(links.queries[0]?.search).toBe("after");
      await waitFor(() =>
        expect(links.savedPreferences[0]).toEqual([
          "lor.board.1",
          { set: { filters: { search: "after" } } },
        ]),
      );
      await waitFor(() =>
        expect(
          window.localStorage.getItem("lor.board.1.unsavedChange.closed"),
        ).toBeNull(),
      );
    });

    it("opens on the whole state an earlier Lore never got to save, and keeps the sets it lacks", async () => {
      FakeLinkProvider.preferences["lor.board.1"] = {
        filters: { search: "before" },
        sort: { field: "title", direction: "desc" },
        savedFilters: [{ name: "Theirs", values: { assignee: "me" } }],
      };
      window.localStorage.setItem(
        "lor.board.1.unsaved",
        JSON.stringify({ filters: { search: "after" } }),
      );
      const { links } = await mount();

      expect(links.queries[0]?.search).toBe("after");
      await waitFor(() =>
        expect(FakeLinkProvider.preferences["lor.board.1"]).toEqual({
          filters: { search: "after" },
          savedFilters: [{ name: "Theirs", values: { assignee: "me" } }],
        }),
      );
      expect(window.localStorage.getItem("lor.board.1.unsaved")).toBeNull();
    });

    describe("with the list open in another tab (#Q6381)", () => {
      const theirs = { name: "Theirs", values: { assignee: "me" } };

      const filterMenu = async (view: ReturnType<typeof render>) => {
        fireEvent.keyDown(view.getByRole("button", { name: "Filter" }), {
          key: "ArrowDown",
        });
        await view.findByRole("menuitem", { name: "Presets" });
      };

      const saveAs = async (view: ReturnType<typeof render>, name: string) => {
        await filterMenu(view);
        fireEvent.click(view.getByRole("menuitem", { name: "Presets" }));
        fireEvent.click(
          await view.findByRole("menuitem", { name: "Save preset" }),
        );
        const dialog = await view.findByRole("alertdialog");
        fireEvent.change(within(dialog).getByRole("textbox"), {
          target: { value: name },
        });
        fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
      };

      const filterOnAgent = async (view: ReturnType<typeof render>) => {
        await filterMenu(view);
        fireEvent.click(
          await view.findByRole("menuitem", { name: /Assignee/ }),
        );
        fireEvent.click(await view.findByRole("option", { name: /An agent/ }));
      };

      it("keeps the set the other tab saved when this one changes a filter", async () => {
        const { view } = await mount();
        // Saved by the other tab, after this one read its state.
        FakeLinkProvider.preferences["lor.board.1"] = {
          savedFilters: [theirs],
        };
        await filterOnAgent(view);

        await waitFor(
          () =>
            expect(FakeLinkProvider.preferences["lor.board.1"]).toEqual({
              filters: { assignee: "agent" },
              savedFilters: [theirs],
            }),
          { timeout: 3000 },
        );
      });

      it("adds its own set to the other tab's, and leaves a set removed there removed", async () => {
        const old = { name: "Old", values: { assignee: "none" } };
        FakeLinkProvider.preferences["lor.board.1"] = {
          filters: { assignee: "agent" },
          savedFilters: [old],
        };
        const { view } = await mount();
        // The other tab removed "Old" and saved a set of its own.
        FakeLinkProvider.preferences["lor.board.1"] = {
          filters: { assignee: "agent" },
          savedFilters: [theirs],
        };
        await saveAs(view, "Ours");

        await waitFor(
          () =>
            expect(
              FakeLinkProvider.preferences["lor.board.1"]?.savedFilters,
            ).toEqual([
              theirs,
              { name: "Ours", values: { assignee: "agent" } },
            ]),
          { timeout: 3000 },
        );
      });

      it("saves a set again under its name after the other tab removed it", async () => {
        const mine = { name: "Mine", values: { assignee: "agent" } };
        FakeLinkProvider.preferences["lor.board.1"] = {
          filters: { assignee: "agent" },
          savedFilters: [mine],
        };
        const { view } = await mount();
        FakeLinkProvider.preferences["lor.board.1"] = {
          filters: { assignee: "agent" },
        };
        await saveAs(view, "Mine");

        await waitFor(
          () =>
            expect(
              FakeLinkProvider.preferences["lor.board.1"]?.savedFilters,
            ).toEqual([mine]),
          { timeout: 3000 },
        );
      });
    });

    it("drops what this browser kept once the server holds the key, and opens on the server's", async () => {
      FakeLinkProvider.preferences["lor.board.1"] = {
        filters: { search: "on the server" },
      };
      window.localStorage.setItem(
        "lor.board.1.filters",
        JSON.stringify({ search: "left over" }),
      );
      const { links } = await mount();

      expect(links.queries[0]?.search).toBe("on the server");
      await waitFor(() =>
        expect(window.localStorage.getItem("lor.board.1.filters")).toBeNull(),
      );
      expect(links.savedPreferences).toEqual([]);
    });

    it("saves what the reader changes to the server, not to localStorage", async () => {
      const { view, links } = await mount();

      fireEvent.keyDown(view.getByRole("button", { name: "Filter" }), {
        key: "ArrowDown",
      });
      fireEvent.click(await view.findByRole("menuitem", { name: /Assignee/ }));
      fireEvent.click(await view.findByRole("option", { name: /An agent/ }));

      await waitFor(
        () =>
          expect(links.savedPreferences.at(-1)).toEqual([
            "lor.board.1",
            { set: { filters: { assignee: "agent" } } },
          ]),
        { timeout: 3000 },
      );
      expect(window.localStorage.getItem("lor.board.1.filters")).toBe(null);
    });

    it("carries the state this browser kept over to the server, once", async () => {
      window.localStorage.setItem(
        "lor.board.1.filters",
        JSON.stringify({ search: "kept locally" }),
      );
      const { links } = await mount();

      expect(links.queries[0]?.search).toBe("kept locally");
      await waitFor(() =>
        expect(links.savedPreferences[0]).toEqual([
          "lor.board.1",
          { set: { filters: { search: "kept locally" } } },
        ]),
      );
      // Moved, not copied: the browser no longer holds it.
      await waitFor(() =>
        expect(window.localStorage.getItem("lor.board.1.filters")).toBeNull(),
      );
    });
  });
});
