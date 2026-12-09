import { I18n } from "@lore/core/web";
import { fireEvent, render, screen } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { afterEach, describe, it } from "vitest";

import {
  readAssistantAgent,
  rememberAssistantAgent,
} from "../src/web/assistant/assistantAgentChoice.ts";
import AssistantAgentPicker from "../src/web/assistant/AssistantAgentPicker.tsx";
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
