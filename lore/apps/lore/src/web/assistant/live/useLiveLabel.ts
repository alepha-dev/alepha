import { JobCiRuns } from "@lore/core/schemas";
import { useI18n } from "alepha/react/i18n";

import { JobRunView } from "../cards/JobRunView.ts";
import { useAssistantToolLabel } from "../useAssistantToolLabel.ts";
import type { SessionLiveState } from "./SessionLive.ts";

/**
 * Says what a job does now in a few words: "Thinking", "Running tests",
 * "Waiting on tests", "Waiting on Release", "Updating #Q12".
 */
export const useLiveLabel = (): ((state: SessionLiveState) => string) => {
  const { tr } = useI18n();
  const toolLabel = useAssistantToolLabel();
  return (state) => {
    const main = state.main;
    if (state.phase === "waiting" && state.ci) {
      return tr("assistant.live.waiting.ci", {
        args: [JobCiRuns.shortName(state.ci)],
      });
    }
    if (state.phase === "thinking" || !main) {
      return tr("assistant.live.thinking");
    }
    if (state.phase === "waiting") {
      if (state.steps.length > 1) {
        return tr("assistant.live.waiting.many", {
          args: [String(state.steps.length)],
        });
      }
      return main.topic === "verify"
        ? tr("assistant.live.waiting.verify")
        : main.topic === "tests"
          ? tr("assistant.live.waiting.tests")
          : tr("assistant.live.waiting.command");
    }
    if (main.run) {
      const name = main.run.checks?.length
        ? tr("assistant.card.check.verify")
        : tr("assistant.card.tests.title");
      const failures = JobRunView.failures(main.run);
      const detail =
        failures > 0
          ? tr("assistant.card.tests.failed", { args: [String(failures)] })
          : JobRunView.at(main.run);
      if (detail) return `${name} · ${detail}`;
    }
    if (main.quest) {
      return tr("assistant.live.running.update", {
        args: [`#Q${main.quest}`],
      });
    }
    return main.topic === "verify"
      ? tr("assistant.live.running.verify")
      : main.topic === "tests"
        ? tr("assistant.live.running.tests")
        : (toolLabel(main.tool, "running") ?? main.tool);
  };
};
