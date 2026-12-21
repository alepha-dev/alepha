import type { AiChatToolSummary } from "@alepha/ui/ai";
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
 * assistant panel say the same thing in the same words. An agent job's run
 * says what it did by verb, as a desktop agent does: "Edited 3 files +8 −8,
 * ran 6 commands" (#Q5800).
 */
export const useChatToolSummary = (): AiChatToolSummary => {
  const { tr } = useI18n();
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
    const { read, changed, ran, edited, added, removed } =
      trace.summarize(tools);
    const failedCount = tools.filter((tool) => tool.state === "failed").length;
    const phrases: string[] = [];
    if (edited > 0) {
      const files = tr("chat.bot.trace.edited", {
        args: [counted([{ kind: "file", count: edited }])],
      });
      // The lines belong to the files edited: "Edited 3 files +8 −8".
      phrases.push(
        added > 0 || removed > 0
          ? tr("chat.bot.trace.lines", {
              args: [files, String(added), String(removed)],
            })
          : files,
      );
    }
    if (ran > 0) {
      phrases.push(
        tr("chat.bot.trace.ran", {
          args: [counted([{ kind: "command", count: ran }])],
        }),
      );
    }
    if (read.length) {
      phrases.push(tr("chat.bot.trace.read", { args: [counted(read)] }));
    }
    if (changed.length) {
      phrases.push(tr("chat.bot.trace.changed", { args: [counted(changed)] }));
    }
    if (phrases.length === 0) {
      return tr("chat.bot.trace.failed");
    }
    const sentence = tr("chat.bot.trace.sentence", {
      args: [phrases.join(", ")],
    });
    const base = sentence.charAt(0).toLocaleUpperCase() + sentence.slice(1);
    return failedCount > 0
      ? tr("chat.bot.trace.withFailed", {
          args: [base, String(failedCount)],
        })
      : base;
  };
};
