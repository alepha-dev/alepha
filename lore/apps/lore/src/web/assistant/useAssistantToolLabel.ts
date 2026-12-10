import type { AiChatToolLabel } from "@alepha/ui/ai";
import { normalizeChatToolName } from "@lore/core/schemas";
import type { I18n } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import { useCallback } from "react";

/**
 * Every tool the assistant may run, read and write (#Q3209, #Q3210, #Q3212):
 * each has `assistant.tool.<name>.running` and `.done` in both dictionaries,
 * under the `assistant.tool.` dynamic prefix `check:i18n` is told about.
 */
const LABELLED = new Set([
  "project_info",
  "quest_list",
  "quest_get",
  "getEpicRefs",
  "epic_get",
  "folio_search",
  "folio_get",
  "release_list",
  "release_get",
  "feedback_list",
  "feedback_get",
  "feedback_targets",
  "search",
  "searchDocs",
  "quest_create",
  "quest_comment_add",
  "quest_update",
  "quest_complete",
  "folio_create",
  "folio_update",
  "feedback_submit",
  // The writes that run at once since #Q4611, whose done line names them.
  "quest_accept",
  "quest_shelve",
  // Handing a quest to a member, which starts nothing (#Q4819).
  "quest_assign",
  "epic_create",
  "feedback_accept",
  "feedback_reject",
  "dashboard_card_add",
  "dashboard_card_update",
  // A project agent's own memory (#Q4612).
  "memory_update",
  // Host-local tools used by host-backed chat sessions (#Q4894).
  "host_read",
  "host_grep",
  "host_glob",
  "host_ls",
  "host_bash",
  "host_web_fetch",
  "host_web_search",
]);

/**
 * Names each tool step in the reader's words (#Q3211): "Listing quests"
 * while it runs, "Listed quests" once done, and the running label marked
 * failed or cancelled otherwise. A tool outside the set, any of the MCP's
 * others a large-toolset vendor is offered (#Q4631), reads from its name:
 * "Running epic update", "Ran epic update".
 */
export const useAssistantToolLabel = (): AiChatToolLabel => {
  const { tr } = useI18n<I18n, "en">();
  return useCallback<AiChatToolLabel>(
    (rawName, state) => {
      const name = normalizeChatToolName(rawName);
      const label = (suffix: "running" | "done") =>
        LABELLED.has(name)
          ? tr(`assistant.tool.${name}.${suffix}` as Parameters<typeof tr>[0])
          : tr(`assistant.tool.generic.${suffix}`, {
              args: [readable(name)],
            });
      if (state === "done") {
        return label("done");
      }
      if (state === "running") {
        return label("running");
      }
      return tr(
        state === "failed" ? "assistant.tool.failed" : "assistant.tool.denied",
        { args: [label("running")] },
      );
    },
    [tr],
  );
};

/**
 * A tool's name as words: `quest_objective_set` reads "quest objective
 * set", `getEpicRefs` "get epic refs".
 */
const readable = (name: string): string =>
  name
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .toLowerCase()
    .trim();
