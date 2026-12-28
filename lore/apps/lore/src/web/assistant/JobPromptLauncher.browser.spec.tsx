import { DialogProvider, Toaster } from "@alepha/ui";
import type { PromptResource } from "@lore/core/schemas";
import { projectFixture, virtualClientFake } from "@lore/core/testing";
import { BotConsent, currentProjectAtom, I18n } from "@lore/core/web";
import { PromptsI18n } from "@lore/prompts/web";
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { currentUserAtom } from "alepha/security";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import { AppI18n } from "../AppI18n.ts";
import JobPromptLauncher from "./JobPromptLauncher.tsx";
import type { AssistantAgent } from "./useAssistantAgents.ts";

const makePrompt = (
  overrides: Partial<PromptResource> & { name: string; title: string },
): PromptResource => ({
  builtin: true,
  description: "Run an autonomous task on the project.",
  args: [],
  text: "Do the work.",
  source: "write",
  enabled: true,
  permission: "quest:update",
  timeoutSeconds: 1800,
  on: "manual",
  maxRunsPerHour: 10,
  maxRunsPerDay: 50,
  concurrency: "queue",
  settleSeconds: 0,
  consecutiveFailures: 0,
  pins: [],
  ...overrides,
});

const HOSTS_RESPONSE = {
  hosts: ["runner-1"],
  agents: [],
};

describe("JobPromptLauncher (#Q5655)", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  let alepha: Alepha | undefined;

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (options: {
    prompts: PromptResource[];
    hosts?: typeof HOSTS_RESPONSE;
    onStarted?: (roomId: string) => void;
    bot?: AssistantAgent;
    onRunPrompt?: (
      name: string,
      body: Record<string, unknown>,
    ) => { roomId?: string; queuedBehind?: string };
  }) => {
    class FakeLinkProvider extends LinkProvider {
      override client(): any {
        return virtualClientFake({
          listPrompts: async () => ({ items: options.prompts }),
          listPromptHosts: async () => options.hosts ?? HOSTS_RESPONSE,
          runPrompt: async ({
            params,
            body,
          }: {
            params: { name: string };
            body: Record<string, unknown>;
          }) =>
            options.onRunPrompt?.(params.name, body) ?? {
              roomId: "00000000-0000-4000-8000-000000000099",
            },
        });
      }
    }

    alepha = Alepha.create({ env: { LOG_LEVEL: "error" } })
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n);
    alepha.inject(I18n);
    alepha.inject(PromptsI18n);
    alepha.inject(AppI18n);
    alepha.inject(BotConsent);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");

    alepha.store.set(currentUserAtom, {
      id: "user-1",
      username: "ada",
      email: "ada@example.com",
      roles: ["user"],
    });
    alepha.store.set(
      currentProjectAtom,
      projectFixture({
        id: 1,
        slug: "acme",
        title: "Acme",
        permissions: ["machine:read", "quest:update", "prompt:manage"],
      }),
    );

    return render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <JobPromptLauncher
            projectId={1}
            projectSlug="acme"
            {...(options.bot ? { bot: options.bot } : {})}
            onStarted={options.onStarted ?? (() => {})}
          />
          <Toaster />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
  };

  it("uses a full-width outer scroller without justify-center clipping, groups Custom vs Built-in, and renders equal-height cards with metadata", async ({
    expect,
  }) => {
    const prompts: PromptResource[] = [
      makePrompt({
        name: "release-prep",
        title: "Release prep",
        builtin: false,
        description: "Verify changelog and release tags.",
        source: "write",
        args: [{ name: "epic", type: "epic" }],
      }),
      makePrompt({
        name: "work-on-quest",
        title: "Work on quest",
        builtin: true,
        description: "Implement a single quest.",
        source: "write",
        args: [
          { name: "quest", type: "quest" },
          { name: "folio", type: "folio" },
        ],
      }),
      makePrompt({
        name: "triage-feedback",
        title: "Triage feedback",
        builtin: true,
        description:
          "Inspect incoming feedback items, reproduce them, and file clear quests with reproduction steps.",
        source: "read",
        args: [],
      }),
    ];

    const view = await mount({ prompts });
    const launcher = await view.findByTestId("job-prompt-launcher");
    expect(launcher.className).toContain("overflow-y-auto");
    expect(launcher.className).toContain("w-full");
    expect(launcher.className).not.toContain("justify-center");
    expect(launcher.className).not.toContain("max-w-");
    expect(launcher.getAttribute("tabindex")).toBe("0");

    const list = await view.findByTestId("job-prompt-launcher-list");
    const customGroup = within(list).getByTestId(
      "job-prompt-launcher-group-custom",
    );
    const builtinGroup = within(list).getByTestId(
      "job-prompt-launcher-group-builtin",
    );
    expect(
      within(customGroup).getByTestId("job-prompt-option-release-prep"),
    ).toBeTruthy();
    expect(
      within(builtinGroup).getByTestId("job-prompt-option-work-on-quest"),
    ).toBeTruthy();
    expect(
      within(builtinGroup).getByTestId("job-prompt-option-triage-feedback"),
    ).toBeTruthy();

    // Every prompt card button stretches to fill its grid cell height.
    for (const p of prompts) {
      const btn = view.getByTestId(`job-prompt-option-${p.name}`);
      expect(btn.className).toContain("h-full");
    }

    // Subtle metadata cues for source and input count.
    expect(
      view.getByTestId("job-prompt-meta-source-release-prep").textContent,
    ).toContain("Write");
    expect(
      view.getByTestId("job-prompt-meta-args-release-prep").textContent,
    ).toContain("1 input");
    expect(
      view.getByTestId("job-prompt-meta-args-work-on-quest").textContent,
    ).toContain("2 inputs");
    expect(
      view.getByTestId("job-prompt-meta-source-triage-feedback").textContent,
    ).toContain("Read");
  });

  it("filters prompts by title, description, and name, shows no-results state, and clears filter", async ({
    expect,
  }) => {
    const prompts: PromptResource[] = [
      makePrompt({
        name: "work-on-quest",
        title: "Work on quest",
        description: "Pick one quest and ship a PR.",
      }),
      makePrompt({
        name: "audit-security",
        title: "Security audit",
        description: "Scan endpoints for auth regressions.",
      }),
    ];

    const view = await mount({ prompts });
    await view.findByTestId("job-prompt-option-work-on-quest");

    const input = view.getByTestId(
      "job-prompt-launcher-search",
    ) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "auth regressions" } });

    expect(view.queryByTestId("job-prompt-option-work-on-quest")).toBeNull();
    expect(view.getByTestId("job-prompt-option-audit-security")).toBeTruthy();

    fireEvent.change(input, { target: { value: "does-not-exist" } });
    expect(view.getByTestId("job-prompt-launcher-no-results")).toBeTruthy();

    fireEvent.click(view.getByTestId("job-prompt-launcher-search-clear"));
    expect(input.value).toBe("");
    expect(view.getByTestId("job-prompt-option-work-on-quest")).toBeTruthy();
    expect(view.getByTestId("job-prompt-option-audit-security")).toBeTruthy();
  });

  it("opens PromptRunDialog on click and invokes onStarted with the created roomId", async ({
    expect,
  }) => {
    const startedRooms: string[] = [];
    const runCalls: string[] = [];
    const prompts: PromptResource[] = [
      makePrompt({
        name: "loose-quests",
        title: "Loose quests",
        description: "Work loose todo quests.",
        args: [],
      }),
    ];

    const view = await mount({
      prompts,
      onStarted: (roomId) => startedRooms.push(roomId),
      onRunPrompt: (name) => {
        runCalls.push(name);
        return { roomId: "00000000-0000-4000-8000-000000000042" };
      },
    });

    const card = await view.findByTestId("job-prompt-option-loose-quests");
    fireEvent.click(card);

    const dialog = await view.findByRole("dialog");
    const submitButton = within(dialog).getByRole("button", { name: /^Run/i });
    fireEvent.click(submitButton);

    await waitFor(() => {
      expect(runCalls).toEqual(["loose-quests"]);
      expect(startedRooms).toEqual(["00000000-0000-4000-8000-000000000042"]);
    });
  });

  it("preserves no-hosts and empty-prompts testids", async ({ expect }) => {
    const noHostsView = await mount({
      prompts: [makePrompt({ name: "one", title: "One" })],
      hosts: { hosts: [], agents: [] },
    });
    expect(
      await noHostsView.findByTestId("job-prompt-launcher-no-hosts"),
    ).toBeTruthy();
    cleanup();
    await alepha?.stop();
    alepha = undefined;

    const emptyView = await mount({ prompts: [] });
    expect(
      await emptyView.findByTestId("job-prompt-launcher-empty"),
    ).toBeTruthy();
  });
  it("lists a job-mode bot's own prompts under it, and every prompt naming no bot under Job (#E240)", async ({
    expect,
  }) => {
    const prompts = [
      makePrompt({ name: "work-quest", title: "Work a quest" }),
      makePrompt({
        name: "review-pr",
        title: "Review a pull request",
        bot: "reviewer",
      }),
      makePrompt({ name: "my-own", title: "My own prompt", builtin: false }),
    ];

    const asJob = await mount({ prompts });
    await waitFor(() =>
      expect(asJob.getByTestId("job-prompt-option-work-quest")).toBeTruthy(),
    );
    expect(asJob.getByTestId("job-prompt-option-my-own")).toBeTruthy();
    expect(asJob.queryByTestId("job-prompt-option-review-pr")).toBeNull();
    expect(
      asJob.getByTestId("job-prompt-launcher-bot").getAttribute("data-bot"),
    ).toBe("runner");
    cleanup();
    await alepha?.stop();

    const asReviewer = await mount({
      prompts,
      bot: {
        id: "reviewer",
        name: "Reviewer",
        builtin: "reviewer",
        mode: "job",
        sprite: "reviewer",
      },
    });
    await waitFor(() =>
      expect(
        asReviewer.getByTestId("job-prompt-option-review-pr"),
      ).toBeTruthy(),
    );
    expect(asReviewer.queryByTestId("job-prompt-option-work-quest")).toBeNull();
    expect(asReviewer.queryByTestId("job-prompt-option-my-own")).toBeNull();
    expect(asReviewer.getByTestId("job-prompt-launcher-bot").textContent).toBe(
      "Reviewer",
    );
  });
});
