import { ToolTrace } from "@lore/chat/web";
import { projectFixture } from "@lore/core/testing";
import {
  assistantAskAtom,
  AssistantSuggestionRegistry,
  currentProjectAtom,
  I18n,
} from "@lore/core/web";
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
import { AlephaReactRouter } from "alepha/react/router";
import { currentUserAtom } from "alepha/security";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import {
  readAssistantAgent,
  rememberAssistantAgent,
} from "../src/web/assistant/assistantAgentChoice.ts";
import AssistantAgentPicker from "../src/web/assistant/AssistantAgentPicker.tsx";
import { assistantOpenAtom } from "../src/web/assistant/assistantOpenAtom.ts";
import AssistantPanel from "../src/web/assistant/AssistantPanel.tsx";
import type { AssistantAgent } from "../src/web/assistant/useAssistantAgents.ts";

const MIMI = { id: crypto.randomUUID(), name: "Mimi" } as AssistantAgent;
const JARVIS = { id: crypto.randomUUID(), name: "Jarvis" } as AssistantAgent;

describe("AssistantAgentPicker", () => {
  let alepha: Alepha | undefined;

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
    globalThis.localStorage.clear();
  });

  const mount = async (selected?: AssistantAgent) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n)
      .with(I18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    const picked: (string | undefined)[] = [];
    render(
      <AlephaContext.Provider value={alepha}>
        <AssistantAgentPicker
          agents={[MIMI, JARVIS]}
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

/**
 * The assistant answers, and the project has one agent, Mimi.
 */
class PanelLinks extends LinkProvider {
  public chats: any[] = [];
  public lists: any[] = [];

  override client(): any {
    return new Proxy(
      {},
      {
        get: (_target, action: string) =>
          Object.assign(
            async (input: any) => {
              if (action === "chat") {
                this.chats.push(input.body);
                return (async function* () {
                  yield { type: "end", reason: "stop" };
                })();
              }
              if (action === "aiAssistantStatus") {
                return { enabled: true, allowed: true };
              }
              if (action === "listChatAgents") {
                await agentsGate;
                return { enabled: true, items: [MIMI] };
              }
              if (action === "listConversations") {
                this.lists.push(input);
                return [];
              }
              return {};
            },
            { can: () => true },
          ),
      },
    );
  }
}

describe("AssistantPanel", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
    globalThis.localStorage.clear();
  });

  const boot = async () => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: PanelLinks })
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n)
      .with(I18n)
      .with(ToolTrace)
      .with(AssistantSuggestionRegistry);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(currentUserAtom, {
      id: crypto.randomUUID(),
      roles: ["user"],
    } as never);
    alepha.store.set(currentProjectAtom, projectFixture({ id: 7 }));
    render(
      <AlephaContext.Provider value={alepha}>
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

    app.store.set(currentProjectAtom, projectFixture({ id: 8 }));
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
        query: { scope: "8", noPersona: true },
      }),
    );

    // The same project again (a page within it) leaves it open.
    app.store.set(currentProjectAtom, projectFixture({ id: 8 }));
    expect(app.store.get(assistantOpenAtom)).toBe(true);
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

    await waitFor(() => expect(app.inject(PanelLinks).chats).toHaveLength(1));
    expect(app.store.get(assistantOpenAtom)).toBe(true);
    const body = app.inject(PanelLinks).chats[0];
    expect(body.message).toBe("Apply the answer.");
    expect(body.conversationId).toBeUndefined();
    expect(body.persona).toBeUndefined();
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
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: PanelLinks })
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n)
      .with(I18n)
      // What the panel injects, before the container locks.
      .with(ToolTrace)
      .with(AssistantSuggestionRegistry);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(currentUserAtom, {
      id: crypto.randomUUID(),
      roles: ["user"],
    } as never);
    alepha.store.set(currentProjectAtom, projectFixture({ id: 7 }));
    alepha.store.set(assistantOpenAtom, true);
    render(
      <AlephaContext.Provider value={alepha}>
        <AssistantPanel />
      </AlephaContext.Provider>,
    );

    const card = await screen.findByTestId("ai-chat-float");
    // Lore's new conversation: her listening portrait, her name and a line,
    // centred (#Q4883).
    expect(screen.getByTestId("assistant-listening")).toBeTruthy();
    const loreWelcome = screen.getByTestId("assistant-lore-welcome");
    expect(loreWelcome.textContent).toContain("Lore");
    expect(loreWelcome.textContent).toContain(
      "Ask Lore anything about this project.",
    );
    expect(
      screen.getByTestId("ai-chat-empty").getAttribute("data-centered"),
    ).toBe("true");
    // jsdom lays nothing out: the card's box is given.
    card.getBoundingClientRect = () =>
      ({ left: 500, top: 300, width: 400, height: 400 }) as DOMRect;
    const header = screen.getByTestId("ai-chat-header");
    fireEvent.pointerDown(header, { button: 0, clientX: 600, clientY: 320 });
    fireEvent.pointerMove(header, { buttons: 1, clientX: 500, clientY: 270 });
    fireEvent.pointerUp(header, { clientX: 500, clientY: 270 });
    expect(card.style.transform).toBe("translate(-100px, -50px)");

    fireEvent.click(await screen.findByTestId("assistant-agent-picker"));
    fireEvent.click(await screen.findByTestId("assistant-agent-option"));

    // Mimi answers now, in the same card, still where it was put.
    await waitFor(() =>
      expect(screen.queryByTestId("assistant-listening")).toBeNull(),
    );
    expect(screen.getByTestId("ai-chat-float")).toBe(card);
    expect(card.style.transform).toBe("translate(-100px, -50px)");
    expect(screen.getByTestId("ai-chat-header").textContent).toContain("Mimi");
    // Her new conversation opens on the same centred welcome (#Q4883):
    // her avatar, her name and a line; the header keeps its own picture.
    const welcome = screen.getByTestId("assistant-agent-welcome");
    expect(welcome.textContent).toContain("Mimi");
    expect(welcome.textContent).toContain(
      "Ask Mimi anything about this project.",
    );
    expect(
      screen.getByTestId("ai-chat-empty").getAttribute("data-centered"),
    ).toBe("true");
    expect(screen.queryByTestId("assistant-lore-welcome")).toBeNull();

    // A double click on the header still brings it back to its corner.
    fireEvent.doubleClick(screen.getByTestId("ai-chat-header"));
    expect(card.style.transform).toBe("");
  });
});
