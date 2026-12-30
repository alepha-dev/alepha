import { ChatI18n } from "@lore/chat/web";
import { ChatFeedHub, ToolTrace } from "@lore/chat/web";
import { projectFixture } from "@lore/core/testing";
import {
  BotConsent,
  assistantAskAtom,
  AssistantSuggestionRegistry,
  currentProjectAtom,
  ElementReferenceRegistry,
  JobChildCardRegistry,
  I18n,
  MemberFeedHub,
  SpeechRecognitionProvider,
} from "@lore/core/web";
import { PlanRequirementsI18n } from "@lore/plan-requirements/web";
import { PlanI18n } from "@lore/plan/web";
import { PromptsI18n } from "@lore/prompts/web";
import { RememberI18n } from "@lore/remember/web";
import { ShipI18n } from "@lore/ship/web";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact, QueryCache } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { AlephaReactRouter, ReactRouter } from "alepha/react/router";
import { currentUserAtom } from "alepha/security";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import { AppI18n } from "@/web/AppI18n.ts";

import {
  readAssistantAgent,
  rememberAssistantAgent,
} from "../src/web/assistant/assistantAgentChoice.ts";
import AssistantAgentPicker from "../src/web/assistant/AssistantAgentPicker.tsx";
import AssistantHeaderButton from "../src/web/assistant/AssistantHeaderButton.tsx";
import {
  assistantActivityAtom,
  assistantOpenAtom,
} from "../src/web/assistant/assistantOpenAtom.ts";
import AssistantPanel from "../src/web/assistant/AssistantPanel.tsx";
import { useAssistantRuntime } from "../src/web/assistant/assistantRuntime.ts";
import type { AssistantAgent } from "../src/web/assistant/useAssistantAgents.ts";

const MIMI = { id: crypto.randomUUID(), name: "Mimi" } as AssistantAgent;
const JARVIS = { id: crypto.randomUUID(), name: "Jarvis" } as AssistantAgent;
const USER_ID = crypto.randomUUID();
const ROOM_ID = crypto.randomUUID();
const ANSWER_ID = crypto.randomUUID();

describe("AssistantAgentPicker", () => {
  let alepha: Alepha | undefined;

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
    globalThis.localStorage.clear();
  });

  const mount = async (
    selected?: AssistantAgent,
    jobAgents?: AssistantAgent[],
  ) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n)
      .with(I18n)
      .with(AppI18n)
      .with(PlanI18n)
      .with(RememberI18n)
      .with(ShipI18n)
      .with(PlanRequirementsI18n)
      .with(ChatI18n)
      .with(PromptsI18n);
    alepha.inject(BotConsent);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    const picked: (string | undefined)[] = [];
    render(
      <AlephaContext.Provider value={alepha}>
        <AssistantAgentPicker
          agents={[MIMI, JARVIS]}
          {...(jobAgents ? { jobAgents, showJob: true } : {})}
          selected={selected}
          onSelect={(id) => picked.push(id)}
        />
      </AlephaContext.Provider>,
    );
    fireEvent.click(screen.getByTestId("assistant-agent-picker"));
    await screen.findByTestId("assistant-agent-lore");
    return picked;
  };

  it("lists Lore, then the project's agents, and picks one", async ({
    expect,
  }) => {
    const picked = await mount();

    const options = screen.getAllByTestId("assistant-agent-option");
    expect(options).toHaveLength(2);
    expect(options[0]!.textContent).toContain("Mimi");
    expect(options[1]!.textContent).toContain("Jarvis");
    fireEvent.click(screen.getAllByTestId("assistant-agent-option")[1]!);
    expect(picked).toEqual([JARVIS.id]);
  });

  it("lists Lore, the job-backed bots, then the project's own, with no heading (#E240, #Q6607)", async ({
    expect,
  }) => {
    const picked = await mount(undefined, [
      { id: "runner", name: "Runner", builtin: "runner", mode: "job" },
      {
        id: "reviewer",
        name: "Reviewer",
        builtin: "reviewer",
        mode: "job",
        sprite: "reviewer",
      },
    ]);

    const items = [
      ...document.querySelectorAll("[data-testid^='assistant-agent-']"),
    ]
      .map((it) => it.getAttribute("data-testid"))
      .filter((it) => it !== "assistant-agent-picker");
    expect(items).toEqual([
      "assistant-agent-lore",
      "assistant-agent-job",
      "assistant-agent-job-bot",
      "assistant-agent-option",
      "assistant-agent-option",
    ]);
    expect(screen.getByRole("menu").textContent).not.toContain("Job bots");
    const reviewer = screen.getByTestId("assistant-agent-job-bot");
    expect(reviewer.textContent).toContain("Reviewer");
    expect(
      reviewer
        .querySelector("[data-testid='bot-avatar']")
        ?.getAttribute("data-builtin"),
    ).toBe("reviewer");
    fireEvent.click(reviewer);
    expect(picked).toEqual(["reviewer"]);
  });

  it("draws the modules' built-in job bots with their own sprite (#Q5700, #Q5704, #Q5811)", async ({
    expect,
  }) => {
    const picked = await mount(undefined, [
      { id: "runner", name: "Runner", builtin: "runner", mode: "job" },
      {
        id: "reviewer",
        name: "Reviewer",
        builtin: "reviewer",
        mode: "job",
        sprite: "reviewer",
      },
      {
        id: "triager",
        name: "Triager",
        builtin: "triager",
        mode: "job",
        sprite: "triager",
      },
    ]);

    const bots = screen.getAllByTestId("assistant-agent-job-bot");
    const review = bots.find((it) => it.textContent?.includes("Reviewer"))!;
    const avatar = review.querySelector("[data-testid='bot-avatar']");
    expect(avatar?.getAttribute("data-builtin")).toBe("reviewer");
    expect(
      avatar
        ?.querySelector("[data-testid='bot-sprite']")
        ?.getAttribute("data-sprite"),
    ).toBe("reviewer");
    const triage = bots.find((it) => it.textContent?.includes("Triager"))!;
    expect(
      triage
        .querySelector("[data-testid='bot-sprite']")
        ?.getAttribute("data-sprite"),
    ).toBe("triager");
    fireEvent.click(review);
    expect(picked).toEqual(["reviewer"]);
  });

  it("goes back to Lore with no agent id", async ({ expect }) => {
    const picked = await mount(MIMI);

    fireEvent.click(screen.getByTestId("assistant-agent-lore"));
    expect(picked).toEqual([undefined]);
  });
});

describe("the remembered pick", () => {
  afterEach(() => globalThis.localStorage.clear());

  it("is kept per project, and Lore forgets it", ({ expect }) => {
    expect(readAssistantAgent(1)).toBeUndefined();

    rememberAssistantAgent(1, MIMI.id);
    rememberAssistantAgent(2, JARVIS.id);
    expect(readAssistantAgent(1)).toBe(MIMI.id);
    expect(readAssistantAgent(2)).toBe(JARVIS.id);

    rememberAssistantAgent(1, undefined);
    expect(readAssistantAgent(1)).toBeUndefined();
    expect(readAssistantAgent(2)).toBe(JARVIS.id);
  });
});

/**
 * Held open, the project's agents answer late: what a slow network does.
 */
let agentsGate: Promise<void> = Promise.resolve();
let sessionTitle: string | undefined;
let sessionGate: Promise<void> = Promise.resolve();

/**
 * Controls what `getAssistantStatus` returns for the current test.
 */
let statusResponse: {
  enabled: boolean;
  allowed: boolean;
  reason?: "role";
} = { enabled: true, allowed: true };

/**
 * Controls whether `sendAssistantMessage` returns a still-running answer
 * (for live streaming / activity tests) or an already-done answer.
 */
let answerStatus: "running" | "done" = "done";

/**
 * Scripted host-backed assistant endpoints for `AssistantPanel` and
 * `AssistantHeaderButton` browser specs (#Q4898).
 */
class PanelLinks extends LinkProvider {
  public sends: Array<{ params: any; body: any }> = [];
  public lists: any[] = [];
  public decisions: Array<{ params: any; body: any }> = [];

  override client(): any {
    return new Proxy(
      {},
      {
        get: (_target, action: string) =>
          Object.assign(
            async (input: any) => {
              if (action === "sendAssistantMessage") {
                this.sends.push(input);
                const now = new Date().toISOString();
                return {
                  roomId: input.body.roomId ?? ROOM_ID,
                  message: {
                    id: crypto.randomUUID(),
                    roomId: input.body.roomId ?? ROOM_ID,
                    createdAt: now,
                    authorId: USER_ID,
                    body: input.body.body,
                    references: [],
                    mentions: [],
                    reactions: [],
                    attachments: [],
                  },
                  answer: {
                    id: ANSWER_ID,
                    roomId: input.body.roomId ?? ROOM_ID,
                    createdAt: now,
                    agent: "lore",
                    body: answerStatus === "done" ? "Done." : "",
                    references: [],
                    agentRun: {
                      status: answerStatus,
                      mentionerId: USER_ID,
                    },
                    mentions: [],
                    reactions: [],
                    attachments: [],
                  },
                };
              }
              if (action === "getAssistantStatus") {
                return statusResponse;
              }
              if (action === "listBots") {
                await agentsGate;
                return { enabled: true, items: [MIMI] };
              }
              if (action === "listAssistantConversations") {
                this.lists.push(input);
                return { items: [] };
              }
              if (action === "decideAssistantCall") {
                this.decisions.push(input);
                return { ok: true };
              }
              if (action === "listChatMessages") {
                return { items: [], hasMore: false };
              }
              if (action === "getAssistantSession" && sessionTitle) {
                await sessionGate;
                return { title: sessionTitle, availableModels: [], skills: [] };
              }
              return {};
            },
            { can: () => true },
          ),
      },
    );
  }
}

/**
 * What the Agents page reads as the open conversation's name.
 */
const PublishedTitle = () => (
  <span
    data-testid="published-title"
    data-title={useAssistantRuntime()?.conversationTitle}
  />
);

describe("AssistantPanel", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
    statusResponse = { enabled: true, allowed: true };
    answerStatus = "done";
    agentsGate = Promise.resolve();
    sessionTitle = undefined;
    sessionGate = Promise.resolve();
    globalThis.localStorage.clear();
  });

  const boot = async (options?: {
    withButton?: boolean;
    capabilities?: string[];
  }) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: PanelLinks })
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n)
      .with(I18n)
      .with(AppI18n)
      .with(PlanI18n)
      .with(RememberI18n)
      .with(ShipI18n)
      .with(PlanRequirementsI18n)
      .with(ChatI18n)
      .with(PromptsI18n)
      .with(ToolTrace)
      .with(ChatFeedHub)
      .with(MemberFeedHub)
      .with(ElementReferenceRegistry)
      .with(AssistantSuggestionRegistry)
      .with(JobChildCardRegistry)
      .with(SpeechRecognitionProvider);
    alepha.inject(BotConsent);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(currentUserAtom, {
      id: USER_ID,
      roles: ["user"],
    } as never);
    const caps = options?.capabilities ?? ["plan", "remember", "chat"];
    alepha.store.set(
      currentProjectAtom,
      projectFixture({
        id: 7,
        capabilities: caps as never,
      }),
    );
    render(
      <AlephaContext.Provider value={alepha}>
        {options?.withButton && <AssistantHeaderButton />}
        <PublishedTitle />
        <AssistantPanel />
      </AlephaContext.Provider>,
    );
    return alepha;
  };

  it("closes when the reader moves to another project, and starts afresh there (#Q4884)", async ({
    expect,
  }) => {
    const app = await boot();
    app.store.set(assistantOpenAtom, true);
    await screen.findByTestId("ai-chat-float");

    app.store.set(
      currentProjectAtom,
      projectFixture({
        id: 8,
        capabilities: ["plan", "remember", "chat"],
      }),
    );
    await waitFor(() => expect(app.store.get(assistantOpenAtom)).toBe(false));
    await waitFor(() =>
      expect(screen.queryByTestId("ai-chat-float")).toBeNull(),
    );

    // Opened again in the new project: an empty conversation, scoped to it.
    app.store.set(assistantOpenAtom, true);
    await screen.findByTestId("assistant-lore-welcome");
    fireEvent.click(screen.getByRole("button", { name: "History" }));
    await waitFor(() =>
      expect(app.inject(PanelLinks).lists.at(-1)).toEqual({
        params: { projectId: 8 },
        query: {},
      }),
    );

    // The same project again (a page within it) leaves it open.
    app.store.set(
      currentProjectAtom,
      projectFixture({
        id: 8,
        capabilities: ["plan", "remember", "chat"],
      }),
    );
    expect(app.store.get(assistantOpenAtom)).toBe(true);
  });

  it("keeps a conversation's name while its session is read again (#Q5924)", async ({
    expect,
  }) => {
    sessionTitle = "Cart review";
    const app = await boot();
    app.store.set(assistantOpenAtom, true);
    const card = await screen.findByTestId("ai-chat-float");
    const textarea = card.querySelector("textarea")!;
    fireEvent.change(textarea, { target: { value: "Look at the cart" } });
    fireEvent.keyDown(textarea, { key: "Enter" });
    const title = screen.getByTestId("published-title");
    await waitFor(() => expect(title.dataset.title).toBe("Cart review"));

    sessionGate = new Promise(() => {});
    await act(async () => {
      app.inject(QueryCache).invalidate(["assistant-session", 7, ROOM_ID]);
    });
    expect(title.dataset.title).toBe("Cart review");
  });

  it("sends a page's request as Lore, in the panel it opens, then forgets it (#Q4845)", async ({
    expect,
  }) => {
    // Mimi was the pick: a page's request still goes to Lore.
    rememberAssistantAgent(7, MIMI.id);
    const app = await boot();
    await waitFor(() =>
      expect(app.store.get(assistantAskAtom).available).toBe(true),
    );
    expect(app.store.get(assistantOpenAtom)).toBe(false);

    app.store.set(assistantAskAtom, {
      available: true,
      request: { id: "r1", message: "Apply the answer." },
    });

    await waitFor(() => expect(app.inject(PanelLinks).sends).toHaveLength(1));
    expect(app.store.get(assistantOpenAtom)).toBe(true);
    const sent = app.inject(PanelLinks).sends[0]!;
    expect(sent.params).toEqual({ projectId: 7 });
    expect(sent.body.body).toBe("Apply the answer.");
    expect(sent.body.roomId).toBeUndefined();
    expect(sent.body.agentId).toBeUndefined();
    await waitFor(() =>
      expect(app.store.get(assistantAskAtom).request).toBeUndefined(),
    );
    expect(screen.getByTestId("ai-chat-header").textContent).not.toContain(
      "Mimi",
    );
  });

  it("keeps a page's request with Lore when the remembered agent loads after it (#Q4845)", async ({
    expect,
  }) => {
    rememberAssistantAgent(7, MIMI.id);
    let release = () => {};
    agentsGate = new Promise((resolve) => {
      release = resolve;
    });
    const app = await boot();
    await waitFor(() =>
      expect(app.store.get(assistantAskAtom).available).toBe(true),
    );

    app.store.set(assistantAskAtom, {
      available: true,
      request: { id: "r2", message: "Apply the answer." },
    });
    await screen.findByText("Apply the answer.");

    // Mimi shows up now: the request stays Lore's, its conversation kept.
    release();
    agentsGate = Promise.resolve();
    await waitFor(() =>
      expect(screen.getByTestId("assistant-agent-picker")).toBeTruthy(),
    );
    expect(screen.getByText("Apply the answer.")).toBeTruthy();
    expect(screen.getByTestId("ai-chat-header").textContent).not.toContain(
      "Mimi",
    );
  });

  it("keeps the dragged card where it was when another agent answers, on a centred welcome (#Q4844, #Q4883)", async ({
    expect,
  }) => {
    const app = await boot();
    app.store.set(assistantOpenAtom, true);

    const card = await screen.findByTestId("ai-chat-float");
    // Lore is drawn as its own pixel sprite (#Q5811), not a picture.
    const sprite = (testId: string) =>
      screen
        .getByTestId(testId)
        .querySelector("[data-testid='bot-sprite']")
        ?.getAttribute("data-sprite");
    expect(sprite("assistant-portrait")).toBe("lore");
    expect(sprite("assistant-listening")).toBe("lore");
    const loreWelcome = screen.getByTestId("assistant-lore-welcome");
    expect(loreWelcome.textContent).toContain("Lore");
    expect(loreWelcome.textContent).toContain(
      "Ask Lore anything about this project.",
    );
    expect(
      screen.getByTestId("ai-chat-empty").getAttribute("data-centered"),
    ).toBe("true");
    card.getBoundingClientRect = () =>
      ({ left: 500, top: 300, width: 400, height: 400 }) as DOMRect;
    const header = screen.getByTestId("ai-chat-header");
    fireEvent.pointerDown(header, { button: 0, clientX: 600, clientY: 320 });
    fireEvent.pointerMove(header, { buttons: 1, clientX: 500, clientY: 270 });
    fireEvent.pointerUp(header, { clientX: 500, clientY: 270 });
    expect(card.style.transform).toBe("translate(-100px, -50px)");

    // The selector sits right after the bot's name, on the left (#Q5871);
    // history and the panel's own actions stay on the right.
    const picker = await screen.findByTestId("assistant-agent-picker");
    const titleActions = picker.closest('[data-slot="ai-chat-title-actions"]');
    expect(titleActions).toBeTruthy();
    expect(titleActions?.previousElementSibling?.textContent).toBe("Lore");
    // The title block grows; every button after it is on the right.
    const titleBlock = header.firstElementChild?.nextElementSibling;
    expect(titleBlock?.contains(picker)).toBe(true);
    expect(titleBlock?.className).toContain("flex-1");
    const right = [...header.children].slice(
      [...header.children].indexOf(titleBlock as Element) + 1,
    );
    expect(right.length).toBeGreaterThanOrEqual(3);

    fireEvent.click(picker);
    fireEvent.click(await screen.findByTestId("assistant-agent-option"));

    await waitFor(() =>
      expect(screen.queryByTestId("assistant-listening")).toBeNull(),
    );
    expect(screen.getByTestId("ai-chat-float")).toBe(card);
    expect(card.style.transform).toBe("translate(-100px, -50px)");
    expect(screen.getByTestId("ai-chat-header").textContent).toContain("Mimi");
    const welcome = screen.getByTestId("assistant-agent-welcome");
    expect(welcome.textContent).toContain("Mimi");
    expect(welcome.textContent).toContain(
      "Ask Mimi anything about this project.",
    );
    expect(
      screen.getByTestId("ai-chat-empty").getAttribute("data-centered"),
    ).toBe("true");
    expect(screen.queryByTestId("assistant-lore-welcome")).toBeNull();

    // A double click on the header brings it back to its corner.
    fireEvent.doubleClick(screen.getByTestId("ai-chat-header"));
    expect(card.style.transform).toBe("");
  });

  it("hides header button with chat off or no engine, and disables it without ai:chat (#Q4898)", async ({
    expect,
  }) => {
    // Chat capability off -> hidden.
    const app1 = await boot({
      withButton: true,
      capabilities: ["plan", "remember"],
    });
    expect(screen.queryByTestId("assistant-button")).toBeNull();
    cleanup();
    await app1.stop();
    alepha = undefined;

    // Chat on, engine absent -> hidden.
    statusResponse = { enabled: false, allowed: false };
    const app2 = await boot({ withButton: true });
    await waitFor(() =>
      expect(screen.queryByTestId("assistant-button")).toBeNull(),
    );
    cleanup();
    await app2.stop();
    alepha = undefined;

    // Chat on, engine present, caller lacks ai:chat -> disabled with role tooltip.
    statusResponse = { enabled: true, allowed: false, reason: "role" };
    await boot({ withButton: true });
    const button = await screen.findByTestId("assistant-button");
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.getAttribute("data-off")).toBe("role");
  });

  it("streams live frames, approves write cards, tracks closed activity, and invalidates after MCP writes (#Q4898)", async ({
    expect,
  }) => {
    answerStatus = "running";
    const app = await boot({ withButton: true });
    const router = app.inject(ReactRouter);
    let invalidated = 0;
    router.invalidate = async () => {
      invalidated += 1;
    };

    const button = await screen.findByTestId("assistant-button");
    fireEvent.click(button);
    const card = await screen.findByTestId("ai-chat-float");

    const textarea = card.querySelector("textarea")!;
    fireEvent.change(textarea, { target: { value: "Delete epic 3" } });
    fireEvent.keyDown(textarea, { key: "Enter" });
    await waitFor(() => expect(app.inject(PanelLinks).sends).toHaveLength(1));

    // Close while turn is running -> the activity reads running.
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() =>
      expect(app.store.get(assistantActivityAtom)).toBe("running"),
    );

    const hub = app.inject(ChatFeedHub);
    const now = new Date().toISOString();

    // Live frame pauses on a risky write -> the activity reads waiting.
    act(() => {
      hub.publish({
        type: "message.updated",
        projectId: 7,
        roomId: ROOM_ID,
        message: {
          id: ANSWER_ID,
          roomId: ROOM_ID,
          createdAt: now,
          agent: "lore",
          body: "Confirming deletion...",
          references: [],
          agentRun: {
            status: "paused",
            mentionerId: USER_ID,
            tool: "epic_delete",
            input: { project: 7, number: 3 },
          },
          mentions: [],
          reactions: [],
          attachments: [],
        },
      });
    });
    await waitFor(() =>
      expect(app.store.get(assistantActivityAtom)).toBe("waiting"),
    );

    // Reopen and approve the confirmation card.
    fireEvent.click(button);
    await screen.findByText("Confirming deletion...");
    const approve = await screen.findByRole("button", { name: "Approve" });
    fireEvent.click(approve);
    await waitFor(() =>
      expect(app.inject(PanelLinks).decisions).toHaveLength(1),
    );
    expect(app.inject(PanelLinks).decisions[0]).toEqual({
      params: { projectId: 7, roomId: ROOM_ID, messageId: ANSWER_ID },
      body: { decision: "approve" },
    });

    // Close again, then finish with an MCP write tool -> unread + router.invalidate().
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    act(() => {
      hub.publish({
        type: "message.updated",
        projectId: 7,
        roomId: ROOM_ID,
        message: {
          id: ANSWER_ID,
          roomId: ROOM_ID,
          createdAt: now,
          agent: "lore",
          body: "Deleted epic #E3.",
          references: [],
          agentRun: {
            status: "done",
            mentionerId: USER_ID,
            tools: [{ name: "quest_create", state: "done" }],
          },
          mentions: [],
          reactions: [],
          attachments: [],
        },
      });
    });
    await waitFor(() =>
      expect(app.store.get(assistantActivityAtom)).toBe("unread"),
    );
    await waitFor(() => expect(invalidated).toBe(1));
  });
});
