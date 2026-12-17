import { ChatI18n } from "@lore/chat/web";
import { I18n } from "@lore/core/web";
import { PlanRequirementsI18n } from "@lore/plan-requirements/web";
import { PlanI18n } from "@lore/plan/web";
import { PromptsI18n } from "@lore/prompts/web";
import { RememberI18n } from "@lore/remember/web";
import { ShipI18n } from "@lore/ship/web";
import { render, screen } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { afterEach, describe, it } from "vitest";

import { AppI18n } from "@/web/AppI18n.ts";
import { useAssistantToolLabel } from "@/web/assistant/useAssistantToolLabel.ts";

const Labels = (props: {
  calls: Array<[string, "running" | "done" | "failed" | "denied"]>;
}) => {
  const label = useAssistantToolLabel();
  return (
    <ul>
      {props.calls.map(([name, state]) => (
        <li key={`${name}-${state}`} data-testid={`${name}-${state}`}>
          {label(name, state)}
        </li>
      ))}
    </ul>
  );
};

/**
 * A tool step in the reader's words (#Q3211), and a tool with no label of
 * its own read from its name (#Q4631): a large-toolset vendor is offered
 * every MCP tool, and none shows a raw identifier.
 */
describe("useAssistantToolLabel", () => {
  let alepha: Alepha | undefined;

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (
    lang: "en" | "fr",
    calls: Array<[string, "running" | "done" | "failed" | "denied"]>,
  ) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaReact)
      .with(AlephaReactI18n);
    alepha.inject(I18n);
    alepha.inject(AppI18n);
    alepha.inject(PlanI18n);
    alepha.inject(RememberI18n);
    alepha.inject(ShipI18n);
    alepha.inject(PlanRequirementsI18n);
    alepha.inject(ChatI18n);
    alepha.inject(PromptsI18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang(lang);
    render(
      <AlephaContext.Provider value={alepha}>
        <Labels calls={calls} />
      </AlephaContext.Provider>,
    );
  };

  it("keeps a labelled tool's own words, and reads any other from its name", async ({
    expect,
  }) => {
    await mount("en", [
      ["quest_list", "done"],
      ["quest_objective_set", "running"],
      ["epic_update", "done"],
      ["epic_delete", "denied"],
      ["release_create", "failed"],
    ]);
    const text = (id: string) => screen.getByTestId(id).textContent;
    expect(text("quest_list-done")).toBe("Listed quests");
    expect(text("quest_objective_set-running")).toBe(
      "Running quest objective set",
    );
    expect(text("epic_update-done")).toBe("Ran epic update");
    expect(text("epic_delete-denied")).toBe("Running epic delete cancelled");
    expect(text("release_create-failed")).toBe("Running release create failed");
  });

  it("reads a tool's name in French too", async ({ expect }) => {
    await mount("fr", [
      ["epic_update", "done"],
      ["Read", "running"],
      ["Bash", "done"],
      ["mcp__lore__quest_list", "done"],
    ]);
    expect(screen.getByTestId("epic_update-done").textContent).toBe(
      "Exécuté : epic update",
    );
    expect(screen.getByTestId("Read-running").textContent).toBe(
      "Lecture d'un fichier",
    );
    expect(screen.getByTestId("Bash-done").textContent).toBe(
      "A exécuté une commande",
    );
    expect(screen.getByTestId("mcp__lore__quest_list-done").textContent).toBe(
      "Quêtes listées",
    );
  });

  it("strips mcp__lore__ and labels host tools in English (#Q4894)", async ({
    expect,
  }) => {
    await mount("en", [
      ["mcp__lore__quest_create", "done"],
      ["Read", "done"],
      ["Grep", "running"],
      ["Glob", "done"],
      ["Bash", "running"],
    ]);
    expect(screen.getByTestId("mcp__lore__quest_create-done").textContent).toBe(
      "Filed a quest",
    );
    expect(screen.getByTestId("Read-done").textContent).toBe("Read a file");
    expect(screen.getByTestId("Grep-running").textContent).toBe(
      "Searching the code",
    );
    expect(screen.getByTestId("Glob-done").textContent).toBe("Found files");
    expect(screen.getByTestId("Bash-running").textContent).toBe(
      "Running a command",
    );
  });
});
