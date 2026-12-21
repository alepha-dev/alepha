import { I18n } from "@lore/core/web";
import { fireEvent, render, screen } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { afterEach, describe, it } from "vitest";

import { ChatI18n } from "../services/ChatI18n.ts";
import { ToolTrace } from "../services/toolTrace.ts";
import ChatAgentTrace, { type ChatAgentTraceProps } from "./ChatAgentTrace.tsx";

/**
 * The summary over an agent's answer: calls counted by what they touched,
 * reads and writes apart, a failed call left out.
 */
describe("ChatAgentTrace", () => {
  let alepha: Alepha | undefined;

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (
    tools: ChatAgentTraceProps["tools"],
    renderContent?: ChatAgentTraceProps["renderContent"],
  ) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaReact)
      .with(AlephaReactI18n);
    alepha.inject(I18n);
    alepha.inject(ChatI18n);
    alepha.inject(ToolTrace);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    render(
      <AlephaContext.Provider value={alepha}>
        <ChatAgentTrace
          tools={tools}
          label={(name) => name}
          renderContent={renderContent}
        />
      </AlephaContext.Provider>,
    );
    return screen.getByTestId("chat-agent-trace").textContent;
  };

  it("counts reads by kind, in the order first used", async ({ expect }) => {
    const text = await mount([
      { name: "quest_list", state: "done" },
      { name: "quest_get", state: "done" },
      { name: "folio_search", state: "done" },
      { name: "quest_get", state: "done" },
    ]);

    expect(text).toContain("Read 3 quests, 1 folio");
  });

  it("says what it changed apart from what it read and appends neutral failed count (#Q5623)", async ({
    expect,
  }) => {
    const text = await mount([
      { name: "project_info", state: "done" },
      { name: "quest_create", state: "done" },
      { name: "folio_get", state: "failed" },
    ]);

    expect(text).toContain("Read the project, changed 1 quest, 1 failed");
    const toggle = screen.getByRole("button");
    expect(toggle.className).not.toContain("text-danger-text");
  });

  it("says an agent job's run by verb: files edited with their lines, commands run (#Q5800)", async ({
    expect,
  }) => {
    const edit = (path: string, added: number, removed: number) => ({
      name: "Edit",
      state: "done" as const,
      kind: "edit" as const,
      card: { type: "edit", path, hunks: [], added, removed, edits: 1 },
    });
    const text = await mount([
      { name: "Bash", state: "done", kind: "shell" },
      edit("a.ts", 3, 1),
      { name: "Bash", state: "done", kind: "shell" },
      edit("b.ts", 4, 6),
      edit("a.ts", 1, 1),
      { name: "Read", state: "done", kind: "read" },
      { name: "Grep", state: "done", kind: "read" },
      { name: "BashOutput", state: "done", kind: "shell" },
      { name: "Bash", state: "failed", kind: "shell" },
    ]);

    expect(text).toContain(
      "Edited 2 files +8 −8, ran 2 commands, read 1 file, 1 search, 1 failed",
    );
  });

  it("says a run of commands alone as Ran N commands (#Q5800)", async ({
    expect,
  }) => {
    const text = await mount(
      Array.from({ length: 6 }, () => ({
        name: "Bash",
        state: "done" as const,
        kind: "shell" as const,
      })),
    );

    expect(text).toContain("Ran 6 commands");
  });

  it("folds to the summary alone, and opens on each write once, linked (#Q4869, #Q5623)", async ({
    expect,
  }) => {
    await mount(
      [
        { name: "quest_get", state: "done" },
        { name: "quest_create", state: "done", summary: "#Q12" },
        { name: "folio_update", state: "failed" },
      ],
      (summary) => <a href="/acme/quests/12">{summary}</a>,
    );

    // Folded: the summary line, and nothing under it.
    expect(screen.queryAllByTestId("ai-chat-tool-done-line")).toHaveLength(0);
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByTestId("ai-chat-tool-trace-line").textContent).toBe(
      "Read 1 quest, changed 1 quest, 1 failed",
    );

    fireEvent.click(screen.getByTestId("ai-chat-tool-trace-line"));
    const steps = screen.getAllByTestId("ai-chat-tool");
    expect(steps.map((step) => step.textContent)).toEqual([
      "quest_getquest_get",
      "quest_create#Q12",
      "folio_updatefolio_updateFailed",
    ]);
    expect(steps[2]!.className).not.toContain("text-danger-text");
    const badge = screen.getByTestId("ai-chat-tool-failed-badge");
    expect(badge.textContent).toBe("Failed");
    expect(badge.className).toContain("text-danger-text");
    const lines = screen.getAllByTestId("ai-chat-tool-done-line");
    expect(lines.map((line) => line.textContent)).toEqual(["quest_create#Q12"]);
    expect(lines[0]!.querySelector("a")?.getAttribute("href")).toBe(
      "/acme/quests/12",
    );
  });
});
