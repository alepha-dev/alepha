import { DialogProvider, Toaster } from "@alepha/ui";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { $page, AlephaReactRouter, ReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import { projectFixture } from "../../../../testing/projectFixture.ts";
import { virtualClientFake } from "../../../../testing/virtualClientFake.ts";
import { currentProjectAtom } from "../../atoms/currentProjectAtom.ts";
import { I18n } from "../../services/I18n.ts";
import { MemberFeedHub } from "../../services/MemberFeedHub.ts";
import MachineRunners from "./MachineRunners.tsx";

const MACHINE = "00000000-0000-4000-8000-0000000000a1";
const JOB = "00000000-0000-4000-8000-0000000000b1";

const world = {
  runners: {
    user: "nfo",
    asSelf: true,
    running: [],
    lanes: { write: 1, read: 3, chat: 4 },
    tools: [
      {
        name: "claude",
        kind: "agent",
        found: true,
        version: "2.1.3",
        signedIn: true,
        account: "nfo@example.app",
        quota: [
          { label: "5h", group: "Claude", usedPercent: 34 },
          { label: "weekly", group: "Claude", usedPercent: 81 },
        ],
        models: [{ id: "opus" }, { id: "sonnet" }],
      },
      {
        name: "antigravity",
        kind: "agent",
        found: true,
        signedIn: true,
        quota: [
          { label: "weekly", group: "Gemini", usedPercent: 97 },
          { label: "weekly", group: "Claude", usedPercent: 12 },
        ],
      },
      { name: "copilot", kind: "agent", found: true },
      { name: "git", kind: "tool", found: true, version: "2.50.1" },
      {
        name: "cf",
        kind: "tool",
        found: true,
        error: "this cf is not Cloudflare's",
      },
      { name: "gemini", kind: "agent", found: false },
      // Bay names a missing binary with an error: it still reads missing.
      {
        name: "bun",
        kind: "tool",
        found: false,
        error: "bun is not on the jobs user's PATH",
      },
      // A tool this Lore cannot read costs that tool, not the tab.
      { name: 42, kind: "tool" },
    ],
  } as Record<string, unknown> | undefined,
};

/**
 * The machine's Runners tab, as `MachineLayout` mounts it.
 */
class Routes {
  machineRunners = $page({
    name: "machineRunners",
    path: "/:projectSlug/machines/:machineSlug/runners",
    component: () => null,
  });
  machineSettings = $page({
    name: "machineSettings",
    path: "/:projectSlug/machines/:machineSlug/settings",
    component: () => null,
  });
  projectJob = $page({
    name: "projectJob",
    path: "/:projectSlug/jobs/:jobId",
    component: () => null,
  });
}

class FakeLinkProvider extends LinkProvider {
  override client(): any {
    return virtualClientFake({
      getMachine: async () => ({
        id: MACHINE,
        slug: "nfo-macbook",
        home: true,
        homeProjectId: 7,
        projectIds: [7],
        modules: ["runners"],
        upgradable: false,
        can: { update: true, delete: true, lend: true },
        configSecretKeys: [],
        inventory: world.runners ? { runners: world.runners } : {},
        inventoryAt: "2026-12-16T10:00:00.000Z",
        stats: [],
        events: [],
        commands: [],
      }),
      // The report names no job running; the queue holds one: it shows.
      listHostJobs: async () => ({
        items: [
          {
            id: JOB,
            kind: "agent",
            status: "running",
            lane: "write",
            queuedAt: "2026-12-16T09:50:00.000Z",
            startedAt: "2026-12-16T09:55:00.000Z",
            project: { id: 7, title: "Acme", slug: "acme" },
            readable: true,
            args: [
              {
                name: "quest",
                type: "quest",
                value: "12",
                reference: "#Q12",
                title: "Fix the login",
              },
            ],
          },
          {
            id: "00000000-0000-4000-8000-0000000000b2",
            kind: "agent",
            status: "succeeded",
            lane: "read",
            queuedAt: "2026-12-16T08:00:00.000Z",
            project: { id: 7, title: "Acme", slug: "acme" },
            readable: true,
          },
        ],
      }),
    });
  }
}

/**
 * A machine's Runners tab, typed (#Q5300): who jobs run as, the lanes with
 * the jobs Lore holds running in each, an agents table, a tools list, and
 * no JSON dump.
 */
describe("MachineRunners", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  let alepha: Alepha | undefined;

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  const show = async () => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n)
      .with(I18n)
      .with(MemberFeedHub);
    alepha.inject(Routes);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(
      currentProjectAtom,
      projectFixture({ id: 7, title: "Acme", slug: "acme" }),
    );
    await alepha.inject(ReactRouter).push("/acme/machines/nfo-macbook/runners");
    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <Toaster />
          <MachineRunners />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
  };

  it("says who jobs run as, and warns when it is Bay's own user", async ({
    expect,
  }) => {
    await show();
    const header = await screen.findByTestId("machine-runners-header");
    expect(header.textContent).toContain("Jobs run as nfo");
    expect(screen.getByTestId("machine-runners-as-self")).toBeTruthy();
  });

  it("lists the running job under its lane, linked, though the report names none", async ({
    expect,
  }) => {
    await show();
    await waitFor(() =>
      expect(screen.getByTestId("machine-lane-write-use").textContent).toBe(
        "1 of 1 running",
      ),
    );
    expect(screen.getByTestId("machine-lane-read-use").textContent).toBe(
      "0 of 3 running",
    );
    const link = screen.getByTestId("machine-lane-job");
    expect(link.textContent).toBe("#Q12 Fix the login");
    expect(link.getAttribute("href")).toBe(`/acme/jobs/${JOB}`);
  });

  it("tables the agents with their sign-in, a quota bar per group and their models", async ({
    expect,
  }) => {
    await show();
    const claude = await screen.findByTestId("machine-agent-claude");
    expect(claude.textContent).toContain("2.1.3");
    expect(claude.textContent).toContain("nfo@example.app");
    expect(
      screen
        .getByTestId("machine-agent-antigravity")
        .querySelectorAll("[data-testid=agent-quota-bar]"),
    ).toHaveLength(2);
    expect(screen.getByTestId("machine-agent-copilot").textContent).toContain(
      "Unknown",
    );
    expect(screen.getByTestId("machine-agent-gemini").textContent).toContain(
      "Not found",
    );
    expect(
      screen.getByTestId("machine-agent-gemini").textContent,
    ).not.toContain("Unknown");
    fireEvent.click(screen.getByRole("button", { name: "2 models" }));
    expect(
      screen.getByTestId("machine-agent-claude-models").textContent,
    ).toContain("sonnet");
  });

  it("lists the tools, an error inline and a missing one grey, and dumps no JSON", async ({
    expect,
  }) => {
    await show();
    await screen.findByTestId("machine-tool-git");
    expect(screen.getByTestId("machine-tool-git").textContent).toBe("2.50.1");
    expect(
      screen.getByTestId("machine-tool-cf").getAttribute("data-state"),
    ).toBe("error");
    expect(screen.getByText("this cf is not Cloudflare's")).toBeTruthy();
    expect(
      screen.getByTestId("machine-tool-bun").getAttribute("data-state"),
    ).toBe("missing");
    expect(document.querySelector("pre")).toBeNull();
  });

  it("says so when the machine reports no runners", async ({ expect }) => {
    world.runners = undefined;
    await show();
    expect(await screen.findByTestId("machine-runners-empty")).toBeTruthy();
  });
});
