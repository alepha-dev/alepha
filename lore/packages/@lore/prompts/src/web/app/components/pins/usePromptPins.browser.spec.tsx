import { DialogProvider } from "@alepha/ui";
import { DataTable } from "@alepha/ui/table";
import type { PromptResource } from "@lore/core/schemas";
import { projectFixture } from "@lore/core/testing";
import { BotConsent, currentProjectAtom, I18n } from "@lore/core/web";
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
import { AlephaReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import { PromptsI18n } from "../../services/PromptsI18n.ts";
import { usePromptPins } from "./usePromptPins.tsx";

const WORK_EPIC = {
  name: "work-epic",
  builtin: true,
  title: "Work on epic",
  description: "",
  args: [
    {
      name: "epic",
      type: "epic",
      accepts: ["ready", "in_progress", "landing"],
    },
  ],
  text: "Work on {{epic.reference}}",
  source: "write",
  enabled: true,
  permission: "quest:update",
  timeoutSeconds: 600,
  on: "manual",
  maxRunsPerHour: 6,
  maxRunsPerDay: 48,
  concurrency: "queue",
  settleSeconds: 0,
  pins: ["epic"],
  pinStatuses: { epic: ["ready", "in_progress"] },
} as unknown as PromptResource;

const LAND_PULL_REQUESTS = {
  name: "land",
  builtin: true,
  title: "Land pull requests",
  description: "",
  args: [],
  text: "Land the open batch",
  source: "write",
  enabled: true,
  permission: "quest:update",
  timeoutSeconds: 600,
  on: "manual",
  maxRunsPerHour: 6,
  maxRunsPerDay: 48,
  concurrency: "queue",
  settleSeconds: 0,
  pins: ["epic"],
  pinStatuses: { epic: ["landing"] },
} as unknown as PromptResource;

const REVIEW_EPIC = {
  name: "review-epic",
  builtin: true,
  title: "Review Epic",
  description: "",
  args: [{ name: "epic", type: "epic", accepts: ["draft", "ready"] }],
  text: "Review {{epic.reference}}",
  source: "read",
  enabled: true,
  permission: "epic:write",
  timeoutSeconds: 600,
  on: "manual",
  maxRunsPerHour: 6,
  maxRunsPerDay: 48,
  concurrency: "unique",
  settleSeconds: 0,
  pins: ["epic"],
} as unknown as PromptResource;

class FakeLinks extends LinkProvider {
  /**
   * The project's ready Agent hosts, set per test.
   */
  public static hosts: string[] = ["desktop"];

  /**
   * The project's prompts, set per test.
   */
  public static prompts: PromptResource[] = [WORK_EPIC];

  /**
   * The run's answer, held until a test releases it.
   */
  public static run: Promise<unknown> = Promise.resolve({ skipped: [] });

  override client(): any {
    const answers: Record<string, () => unknown> = {
      listPromptTitles: () => ({ items: FakeLinks.prompts }),
      listPromptHosts: () => ({ hosts: FakeLinks.hosts, agents: [] }),
      runPrompt: () => FakeLinks.run,
      // The project's default agent account (#Q4637): with none, the
      // dialog offers no Run.
      listAgentAccounts: () => ({
        items: [
          {
            id: "00000000-0000-4000-8000-0000000000a1",
            name: "team",
            agent: "claude",
            kind: "subscription",
            hint: "abcd",
            createdAt: "2026-11-01T10:00:00.000Z",
            home: { id: 1, title: "Acme" },
            isHome: true,
            isDefault: true,
          },
        ],
      }),
    };
    return new Proxy(
      {},
      {
        get: (_target, name: string) =>
          Object.assign(async () => answers[name]?.() ?? { items: [] }, {
            can: () => true,
          }),
      },
    );
  }
}

interface Row {
  number: number;
  title: string;
  status?: string;
  blocked?: string;
  blockedPrompts?: Record<string, string>;
}

interface EpicRowsProps {
  rows?: Row[];
}

/**
 * A list's rows, with what is pinned on the Epic view in their menu.
 */
const EpicRows = (props: EpicRowsProps) => {
  const pins = usePromptPins();
  const rows = props.rows ?? [
    { number: 2, title: "Ready epic", status: "ready" },
  ];
  return (
    <>
      <DataTable<Row>
        data={rows}
        columns={{ title: { label: "Title", cell: (row) => row.title } }}
        rowActions={(row) =>
          pins.rowGroup<Row>("epic", {
            type: "epic",
            value: String(row.number),
            status: row.status ?? "ready",
            ...(row.blocked ? { blocked: row.blocked } : {}),
            ...(row.blockedPrompts
              ? { blockedPrompts: row.blockedPrompts }
              : {}),
          })
        }
      />
      {pins.dialog}
    </>
  );
};

/**
 * A row's Prompts group (#Q4321): one submenu per pinned prompt,
 * labelled with its title, holding a plain Copy and Run.
 */
describe("usePromptPins rowGroup", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  let alepha: Alepha | undefined;

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
    FakeLinks.hosts = ["desktop"];
    FakeLinks.prompts = [WORK_EPIC];
    FakeLinks.run = Promise.resolve({ skipped: [] });
  });

  const mount = async (rows?: Row[]) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinks })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(I18n);
    alepha.inject(PromptsI18n);
    alepha.inject(BotConsent);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(currentProjectAtom, {
      ...projectFixture(),
      slug: "acme",
    } as never);
    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <EpicRows rows={rows} />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
  };

  const menuItem = (name: string | RegExp) =>
    waitFor(() => {
      const found = [...document.querySelectorAll('[role="menuitem"]')].find(
        (it) => {
          const text = (it.textContent ?? "").trim();
          return typeof name === "string" ? text === name : name.test(text);
        },
      );
      if (!found) throw new Error(`no menu item "${name}"`);
      return found as HTMLElement;
    });

  const openSubmenu = async () => {
    await screen.findByText("Ready epic");
    await waitFor(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Open row actions" }));
      await menuItem("Prompts");
    });
    fireEvent.click(await menuItem("Prompts"));
    fireEvent.click(await menuItem("Work on epic"));
    await menuItem("Copy prompt");
  };

  it("offers each pinned prompt as its own submenu under Prompts, and its Run opens the run dialog", async ({
    expect,
  }) => {
    await mount();
    await openSubmenu();
    const run = await menuItem("Run job");
    expect(run.hasAttribute("data-disabled")).toBe(false);
    fireEvent.click(run);

    const dialog = await screen.findByTestId("prompt-run-dialog");
    expect(within(dialog).getByTestId("prompt-run-submit").textContent).toBe(
      "Run",
    );
  });

  it("lists Run disabled, with its reason, when no Agent host is ready (#Q4351)", async ({
    expect,
  }) => {
    FakeLinks.hosts = [];
    await mount();
    await openSubmenu();
    const run = await menuItem(/^Run job/);
    expect(run.textContent).toContain("No Agent host ready");
    expect(run.hasAttribute("data-disabled")).toBe(true);
    fireEvent.click(run);
    expect(screen.queryByTestId("prompt-run-dialog")).toBeNull();
  });
  it("spins Run while the run request is pending, and closes the dialog once it answers (#Q4505)", async ({
    expect,
  }) => {
    let answer: (value: unknown) => void = () => {};
    FakeLinks.run = new Promise((resolve) => {
      answer = resolve;
    });
    await mount();
    await openSubmenu();
    fireEvent.click(await menuItem("Run job"));
    const dialog = await screen.findByTestId("prompt-run-dialog");
    const epic = within(dialog).queryAllByRole("combobox")[0];
    if (epic) fireEvent.click(epic);
    fireEvent.click(within(dialog).getByTestId("prompt-run-submit"));

    await waitFor(() =>
      expect(
        within(dialog)
          .getByTestId("prompt-run-submit")
          .getAttribute("aria-busy"),
      ).toBe("true"),
    );
    answer({ jobId: "00000000-0000-4000-8000-000000000009", skipped: [] });
    await waitFor(() =>
      expect(screen.queryByTestId("prompt-run-dialog")).toBeNull(),
    );
  });

  it("offers Land pull requests instead of Work on epic for a landing epic, and hides it on every other status (#Q5401)", async ({
    expect,
  }) => {
    FakeLinks.prompts = [WORK_EPIC, LAND_PULL_REQUESTS];
    await mount([{ number: 1, title: "Landing epic", status: "landing" }]);
    await screen.findByText("Landing epic");
    await waitFor(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Open row actions" }));
      await menuItem("Prompts");
    });
    fireEvent.click(await menuItem("Prompts"));
    const land = await menuItem("Land pull requests");
    expect(land).toBeTruthy();
    const visibleLabels = [
      ...document.querySelectorAll('[role="menuitem"]'),
    ].map((it) => (it.textContent ?? "").trim());
    expect(visibleLabels).not.toContain("Work on epic");
    fireEvent.click(land);
    expect(await menuItem("Copy prompt")).toBeTruthy();
    expect(await menuItem("Run job")).toBeTruthy();

    for (const status of [
      "draft",
      "ready",
      "in_progress",
      "completed",
      "shelved",
    ]) {
      cleanup();
      await alepha?.stop();
      alepha = undefined;
      if (status === "ready" || status === "in_progress") {
        await mount([{ number: 2, title: `${status} epic`, status }]);
        await screen.findByText(`${status} epic`);
        await waitFor(async () => {
          fireEvent.click(
            screen.getByRole("button", { name: "Open row actions" }),
          );
          await menuItem("Prompts");
        });
        fireEvent.click(await menuItem("Prompts"));
        expect(await menuItem("Work on epic")).toBeTruthy();
        const labels = [...document.querySelectorAll('[role="menuitem"]')].map(
          (it) => (it.textContent ?? "").trim(),
        );
        expect(labels).not.toContain("Land pull requests");
      } else {
        await mount([
          { number: 2, title: `${status} epic`, status },
          { number: 99, title: "Control ready epic", status: "ready" },
        ]);
        await screen.findByText(`${status} epic`);
        // Wait for the control row's actions button so we prove `listPromptTitles`
        // resolved before asserting the non-matching status row has none.
        const buttons = await waitFor(() => {
          const found = screen.getAllByRole("button", {
            name: "Open row actions",
          });
          if (found.length === 0) throw new Error("prompts not loaded yet");
          return found;
        });
        expect(buttons).toHaveLength(1);
        const statusRow = screen.getByText(`${status} epic`).closest("tr")!;
        expect(
          within(statusRow).queryByRole("button", { name: "Open row actions" }),
        ).toBeNull();
      }
    }
  });

  it("disables Run job with the blocking reason for a prompt in item.blockedPrompts while keeping sibling prompts runnable (#Q5411)", async ({
    expect,
  }) => {
    FakeLinks.prompts = [REVIEW_EPIC, WORK_EPIC];
    await mount([
      {
        number: 218,
        title: "Blocked epic",
        blockedPrompts: { "work-epic": "Blocked by Epic 217" },
      },
    ]);
    await screen.findByText("Blocked epic");
    await waitFor(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Open row actions" }));
      await menuItem("Prompts");
    });
    fireEvent.click(await menuItem("Prompts"));
    fireEvent.click(await menuItem("Work on epic"));
    const blockedRun = await menuItem(/^Run job/);
    expect(blockedRun.textContent).toContain("Blocked by Epic 217");
    expect(blockedRun.hasAttribute("data-disabled")).toBe(true);
    fireEvent.click(blockedRun);
    expect(screen.queryByTestId("prompt-run-dialog")).toBeNull();

    // Review Epic on the same blocked epic stays enabled.
    fireEvent.click(await menuItem("Review Epic"));
    const reviewRun = await waitFor(() => {
      const enabled = [...document.querySelectorAll('[role="menuitem"]')].find(
        (it) =>
          (it.textContent ?? "").trim() === "Run job" &&
          !it.hasAttribute("data-disabled"),
      );
      if (!enabled) throw new Error("no enabled Review Epic Run job");
      return enabled as HTMLElement;
    });
    fireEvent.click(reviewRun);
    await screen.findByTestId("prompt-run-dialog");
  });

  it("disables Run job with the item's reason for every prompt that takes the item, never for one that does not (#Q6101)", async ({
    expect,
  }) => {
    FakeLinks.prompts = [
      WORK_EPIC,
      { ...LAND_PULL_REQUESTS, pinStatuses: undefined } as PromptResource,
    ];
    await mount([{ number: 7, title: "Unfinished", blocked: "3 quests left" }]);
    await screen.findByText("Unfinished");
    await waitFor(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Open row actions" }));
      await menuItem("Prompts");
    });
    fireEvent.click(await menuItem("Prompts"));
    fireEvent.click(await menuItem("Work on epic"));
    const blockedRun = await menuItem(/^Run job/);
    expect(blockedRun.textContent).toContain("3 quests left");
    expect(blockedRun.hasAttribute("data-disabled")).toBe(true);
    expect((await menuItem("Copy prompt")).hasAttribute("data-disabled")).toBe(
      false,
    );

    fireEvent.click(await menuItem("Land pull requests"));
    await waitFor(() => {
      const enabled = [...document.querySelectorAll('[role="menuitem"]')].find(
        (it) =>
          (it.textContent ?? "").trim() === "Run job" &&
          !it.hasAttribute("data-disabled"),
      );
      if (!enabled) throw new Error("no enabled Run job");
    });
  });
});
