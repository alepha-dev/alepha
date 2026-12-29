import { useI18n } from "alepha/react/i18n";

import { useAssistantToolLabel } from "../useAssistantToolLabel.ts";
import type { SessionLiveState } from "./SessionLive.ts";

/**
 * Says what a job does now in a few words: "Thinking", "Running tests",
 * "Waiting on tests".
 */
export const useLiveLabel = (): ((state: SessionLiveState) => string) => {
  const { tr } = useI18n();
  const toolLabel = useAssistantToolLabel();
  return (state) => {
    const main = state.main;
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
    return main.topic === "verify"
      ? tr("assistant.live.running.verify")
      : main.topic === "tests"
        ? tr("assistant.live.running.tests")
        : (toolLabel(main.tool, "running") ?? main.tool);
  };
};
