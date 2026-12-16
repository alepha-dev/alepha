import type { AiChatToolSummary } from "@alepha/ui/ai";
import type { I18n } from "@lore/core/web";
import { useInject } from "alepha/react";
import { useI18n } from "alepha/react/i18n";

import { ToolTrace, type ToolKind } from "../services/toolTrace.ts";

// Spelled out, so the i18n check finds every key it reads.
const KIND_LABELS = {
  quest: {
    one: "chat.bot.trace.quest.one",
    other: "chat.bot.trace.quest.other",
  },
  epic: {
    one: "chat.bot.trace.epic.one",
    other: "chat.bot.trace.epic.other",
  },
  folio: {
    one: "chat.bot.trace.folio.one",
    other: "chat.bot.trace.folio.other",
  },
  release: {
    one: "chat.bot.trace.release.one",
    other: "chat.bot.trace.release.other",
  },
  feedback: {
    one: "chat.bot.trace.feedback.one",
    other: "chat.bot.trace.feedback.other",
  },
  project: {
    one: "chat.bot.trace.project",
    other: "chat.bot.trace.project",
  },
  search: {
    one: "chat.bot.trace.search.one",
    other: "chat.bot.trace.search.other",
  },
  file: {
    one: "chat.bot.trace.file.one",
    other: "chat.bot.trace.file.other",
  },
  command: {
    one: "chat.bot.trace.command.one",
    other: "chat.bot.trace.command.other",
  },
  other: {
    one: "chat.bot.trace.other.one",
    other: "chat.bot.trace.other.other",
  },
} as const;

/**
 * The folded line over an agent's tool calls, "Read 6 quests, 1 folio",
 * for the shared `AiChatToolTrace` (#Q4212): Lore's chat rooms and its
 * assistant panel say the same thing in the same words.
 */
export const useChatToolSummary = (): AiChatToolSummary => {
  const { tr } = useI18n<I18n, "en">();
  const trace = useInject(ToolTrace);
  return (tools) => {
    const counted = (items: Array<{ kind: ToolKind; count: number }>) =>
      items
        .map(({ kind, count }) =>
          tr(KIND_LABELS[kind][count === 1 ? "one" : "other"], {
            args: [String(count)],
          }),
        )
        .join(", ");
    const { read, changed } = trace.summarize(tools);
    return read.length && changed.length
      ? tr("chat.bot.trace.readAndChanged", {
          args: [counted(read), counted(changed)],
        })
      : changed.length
        ? tr("chat.bot.trace.changed", { args: [counted(changed)] })
        : read.length
          ? tr("chat.bot.trace.read", { args: [counted(read)] })
          : tr("chat.bot.trace.failed");
  };
};
