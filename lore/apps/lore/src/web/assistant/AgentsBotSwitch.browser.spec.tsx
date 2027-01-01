import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaContext } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import { AppI18n } from "../AppI18n.ts";
import AgentsBotSwitch, {
  type AgentsBotSwitchProps,
} from "./AgentsBotSwitch.tsx";

const MIMI = { id: "bot-1", name: "Mimi" };
const LORE = { id: "lore", name: "Lore", builtin: "lore" };

describe("AgentsBotSwitch (#Q6112)", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  let alepha: Alepha | undefined;

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  const show = async (props: Partial<AgentsBotSwitchProps>) => {
    const picked: Array<string | undefined> = [];
    alepha = Alepha.create().with(AlephaReactI18n);
    alepha.inject(AppI18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    render(
      <AlephaContext.Provider value={alepha}>
        <AgentsBotSwitch
          bot={MIMI}
          agents={[MIMI]}
          jobAgents={[]}
          showLore
          onSelect={(id) => picked.push(id)}
          {...props}
        />
      </AlephaContext.Provider>,
    );
    return picked;
  };

  it("names the bot of the page and hands over the one picked", async ({
    expect,
  }) => {
    const picked = await show({});
    const button = screen.getByTestId("agents-bot-switch");
    expect(button.textContent).toBe("Mimi");
    expect(within(button).getByTestId("bot-avatar")).toBeTruthy();

    fireEvent.click(button);
    const options = await screen.findAllByTestId("agents-bot-switch-option");
    expect(options.map((it) => it.textContent)).toEqual(["Lore", "Mimi"]);
    expect(options[1]!.getAttribute("aria-checked")).toBe("true");

    fireEvent.click(options[0]!);
    // Lore is no bot of the project's: it is picked as none.
    expect(picked).toEqual([undefined]);
  });

  it("lists Lore, the built-in job bots, then the project's own, each with its sprite and no heading (#E240, #Q6607)", async ({
    expect,
  }) => {
    const picked = await show({
      bot: LORE,
      jobAgents: [
        { id: "runner", name: "Runner", builtin: "runner", mode: "job" },
        {
          id: "reviewer",
          name: "Reviewer",
          builtin: "reviewer",
          mode: "job",
          sprite: "reviewer",
        },
      ],
    });
    fireEvent.click(screen.getByTestId("agents-bot-switch"));
    const options = await screen.findAllByTestId("agents-bot-switch-option");
    expect(options.map((it) => it.textContent)).toEqual([
      "Lore",
      "Runner",
      "Reviewer",
      "Mimi",
    ]);
    expect(screen.getByRole("menu").textContent).not.toContain("Job bots");
    const reviewer = options[2]!;
    expect(
      within(reviewer).getByTestId("bot-avatar").getAttribute("data-builtin"),
    ).toBe("reviewer");
    expect(
      within(reviewer).getByTestId("bot-sprite").getAttribute("data-sprite"),
    ).toBe("reviewer");
    fireEvent.click(reviewer);
    expect(picked).toEqual(["reviewer"]);
  });

  it("is no button with a single bot", async ({ expect }) => {
    await show({ bot: LORE, agents: [] });
    expect(screen.getByTestId("agents-bot").textContent).toBe("Lore");
    expect(screen.queryByRole("button")).toBeNull();
  });
});
