import type { ChatAssistantController } from "@lore/chat/api";
import { $inject, z } from "alepha";
import { $command } from "alepha/command";
import { $client } from "alepha/server/links";

import { $projectFlag } from "../schemas/projectFlag.ts";
import { LoreClientService } from "../services/LoreClientService.ts";
import { LoreOutput } from "../services/LoreOutput.ts";
import { LoreProjectResolver } from "../services/LoreProjectResolver.ts";

/**
 * `lore session` (#Q5803): your Agents sessions' wakes, the twins of
 * `session_wake_list`, `session_wake_cancel` and `session_wake_in` (#Q5805). A wake is a turn Lore
 * starts in a session on your behalf, after a timer or on an event, as the
 * session's bot asked.
 */
export class SessionCommand {
  protected readonly client = $inject(LoreClientService);
  protected readonly projects = $inject(LoreProjectResolver);
  protected readonly render = $inject(LoreOutput);

  /**
   * ⚠️ Declared after `client`: a field initializer reading a field declared
   * below it sees `undefined`.
   */
  protected readonly api = $client<ChatAssistantController>(
    this.client.scope(),
  );

  public readonly list = $command({
    name: "list",
    description:
      "The pending wakes of your Agents sessions, or of one session (its room id): when each fires and the bot's note",
    args: z
      .text({
        title: "room",
        description: "The session's room id: only its pending wake.",
      })
      .optional(),
    use: [$projectFlag()],
    flags: z.object({
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print }) => {
      const { projectId } = await this.projects.named(flags.project);
      const page = await this.api.listChatSessionWakes({
        params: { projectId },
        query: args ? { roomId: args } : {},
      });
      if (flags.output === "json") {
        this.render.json(print, { wakes: page.items });
        return;
      }
      this.render.list(
        print,
        page.items.map((wake) => ({
          handle: wake.id,
          title: wake.note,
          fields: [
            wake.kind === "timer"
              ? `at ${wake.wakeAt ?? "?"}`
              : `on ${wake.event ?? "an event"}${wake.subjectId ? ` ${wake.subjectId}` : ""}`,
            `room ${wake.roomId}`,
          ],
        })),
      );
    },
  });

  public readonly cancel = $command({
    name: "cancel",
    description:
      "Cancel a pending wake, by its id (lore session wake list): the session is not woken",
    args: z.text({ title: "id", description: "The wake's id." }),
    use: [$projectFlag()],
    flags: z.object({
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print }) => {
      const { projectId } = await this.projects.named(flags.project);
      await this.api.cancelChatSessionWake({
        params: { projectId, wakeId: args },
      });
      if (flags.output === "json") this.render.json(print, { ok: true });
      else print(`Cancelled ${args}`);
    },
  });

  public readonly in = $command({
    name: "in",
    description:
      "Wake a session (its room id) in a number of minutes, replacing its pending wake: Lore starts a turn in it on your behalf, the note as its message",
    args: z.text({
      title: "room",
      description: "The session's room id.",
    }),
    use: [$projectFlag()],
    flags: z.object({
      minutes: z
        .integer()
        .min(1)
        .max(1440)
        .describe("Minutes from now, 1 to 1440."),
      note: z.text().describe("What the woken turn reads as its message."),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print }) => {
      const { projectId } = await this.projects.named(flags.project);
      const answer = await this.api.wakeChatSessionIn({
        params: { projectId },
        body: { roomId: args, minutes: flags.minutes, note: flags.note },
      });
      if (flags.output === "json") {
        this.render.json(print, answer);
        return;
      }
      print(
        `Wakes at ${answer.wake.wakeAt ?? "?"} (${answer.wakesLeft} wakes left in a row)`,
      );
    },
  });

  public readonly wake = $command({
    name: "wake",
    description: "A session's pending wake: list, cancel, in",
    children: [this.list, this.cancel, this.in],
    handler: async ({ help }) => {
      help();
    },
  });

  public readonly session = $command({
    name: "session",
    description:
      "Your Agents sessions: the wakes Lore starts in them on your behalf",
    children: [this.wake],
    handler: async ({ help }) => {
      help();
    },
  });
}
