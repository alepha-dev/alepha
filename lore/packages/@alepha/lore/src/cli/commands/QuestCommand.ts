import type { ProjectController, PullRequestController } from "@lore/core/api";
import type { EpicController } from "@lore/plan/api";
import type { FeedbackController } from "@lore/plan/api";
import type { QuestCommentController } from "@lore/plan/api";
import type { QuestController } from "@lore/plan/api";
import type { QuestUsageController } from "@lore/plan/api";
import type { ReleaseController } from "@lore/plan/api";
import type { LiveQuestController } from "@lore/ship/api";
import { $inject, z } from "alepha";
import { $command, CommandError, UsageError } from "alepha/command";
import { $client } from "alepha/server/links";
import { FileSystemProvider } from "alepha/system";

import { SessionUsageReader } from "../../usage/index.ts";
import {
  pullRequestBodyOf,
  pullRequestFlags,
  pullRequestLabelOf,
  pullRequestLineOf,
} from "../schemas/pullRequestFlags.ts";
import { LoreClientService } from "../services/LoreClientService.ts";
import { LoreOutput } from "../services/LoreOutput.ts";
import { LoreProjectResolver } from "../services/LoreProjectResolver.ts";
import { LoreReferences } from "../services/LoreReferences.ts";
import {
  type LoreRefusalContext,
  LoreRefusals,
} from "../services/LoreRefusals.ts";
import { SessionUsageHighWater } from "../services/SessionUsageHighWater.ts";
import { SessionUsageLocator } from "../services/SessionUsageLocator.ts";

/**
 * `lore quest list | get | create | update | accept | ready | draft |
 * objective set | comment add | commit add | usage add | hold | unhold | shelve |
 * unshelve | assign | unassign | complete | delete | tags | attachment get`.
 *
 * ```bash
 * lore quest list -p alepha --status in_progress --tag bug
 * lore quest get Q12 -p alepha
 * lore quest create -p alepha --title "Fix it" --area alepha/orm --priority high --description @plan.md
 * lore quest create -p alepha --title "Found in passing" --area alepha/orm --priority low --draft
 * lore quest ready Q13 -p alepha
 * lore quest accept Q12 -p alepha
 * lore quest objective set Q12 --objective 0 -p alepha
 * lore quest complete Q12 -p alepha --message @- --commit 1a2b3c4 --waive 1="manual step"
 * ```
 *
 * Every command is one to four EXISTING actions called over `$client`, and no
 * aggregate: a CLI invocation is a process, and a second HTTP call inside it
 * costs milliseconds and no tokens (#F1264). So these do not reproduce what
 * the MCP tools aggregate for a model's sake: no comment counts or epic refs
 * in the list, no `diagramWarnings`.
 *
 * ## ⚠️ The epic is read before anything is written
 *
 * `quest create --epic` looks the epic up first, so an unknown number fails
 * with nothing written, and refuses before writing when its status already
 * says the attach or the accept will be refused.
 *
 * ## ⚠️ A partial write
 *
 * If the attach or the accept is refused anyway, the quest exists. stdout
 * carries it, in the format asked for, so a script reads its shortId instead
 * of retrying into a duplicate; stderr names what was and was not done; the
 * exit code is 1, never 4, because something was written. Nothing is unwound:
 * deleting from outside over HTTP is worse than saying so.
 *
 * ## ⚠️ The controller types are TYPES, and must stay ones
 *
 * Never re-exported from `index.ts`, or the private `lore` workspace reaches
 * the published `.d.ts` and `scripts/check-dts.ts` fails the build.
 */
export class QuestCommand {
  protected readonly client = $inject(LoreClientService);
  protected readonly projects = $inject(LoreProjectResolver);
  protected readonly refs = $inject(LoreReferences);
  protected readonly refusals = $inject(LoreRefusals);
  protected readonly render = $inject(LoreOutput);
  protected readonly fs = $inject(FileSystemProvider);
  protected readonly sessionLocator = $inject(SessionUsageLocator);
  protected readonly highWater = $inject(SessionUsageHighWater);
  protected readonly usageReader = new SessionUsageReader();

  /**
   * ⚠️ Declared after `client`: a field initializer reading a field declared
   * below it sees `undefined`.
   */
  protected readonly questApi = $client<QuestController>(this.client.scope());
  protected readonly commentApi = $client<QuestCommentController>(
    this.client.scope(),
  );
  protected readonly epicApi = $client<EpicController>(this.client.scope());
  protected readonly usageApi = $client<QuestUsageController>(
    this.client.scope(),
  );
  protected readonly pullRequestApi = $client<PullRequestController>(
    this.client.scope(),
  );
  protected readonly liveApi = $client<LiveQuestController>(
    this.client.scope(),
  );
  protected readonly feedbackApi = $client<FeedbackController>(
    this.client.scope(),
  );
  protected readonly releaseApi = $client<ReleaseController>(
    this.client.scope(),
  );
  protected readonly projectApi = $client<ProjectController>(
    this.client.scope(),
  );

  /**
   * The statuses `getQuests` filters on. Validated here because the action
   * drops a value it does not know and treats an empty list as no filter:
   * `--status accepted`, the word before #Q2269, would list everything.
   */
  public static readonly STATUSES = [
    "draft",
    "todo",
    "in_progress",
    "on_hold",
    "landing",
    "completed",
    "shelved",
  ] as const;

  public static readonly SIZES = ["XS", "S", "M", "L", "XL"];

  /**
   * The attachments worth printing, by the rule `quest_attachment_get` reads
   * them with. Anything else goes to `--out`.
   */
  protected static readonly TEXT_LIKE = /^(text\/|application\/(json|csv))/;

  protected static readonly PROJECT_FLAG = {
    project: z
      .text({
        aliases: ["p"],
        description: "The project, by slug or id. Defaults to LORE_PROJECT.",
      })
      .optional(),
  };

  protected static readonly REF_ARG = z.text({
    title: "ref",
    description:
      "The quest: 12, Q12 or '#Q12'. Quote #Q12: unquoted, a shell reads # as a comment.",
  });

  public readonly list = $command({
    name: "list",
    description: "List a project's quests, newest-updated first",
    flags: z.object({
      ...QuestCommand.PROJECT_FLAG,
      status: z
        .array(z.enum(QuestCommand.STATUSES))
        .describe(
          "Only quests in this status: draft, todo, in_progress, on_hold, landing, completed or shelved. Without it, every status but draft and shelved; with --epic, that epic's drafts too.",
        )
        .optional(),
      tag: z
        .array(z.text())
        .describe("Only quests carrying this tag; several match any of them.")
        .optional(),
      epic: z
        .array(z.text())
        .describe(
          "Only the quests of this epic: 45 or E45; several match any of them.",
        )
        .optional(),
      loose: z
        .boolean()
        .describe(
          "Only the quests filed under no epic. With --epic: those too.",
        )
        .optional(),
      search: z
        .text({ description: "Only titles containing this." })
        .optional(),
      assignee: z
        .text({
          description:
            "Only the quests of this assignee: me, none, agent, or a member's handle or user id. A todo quest with one is assigned, not started.",
        })
        .optional(),
      limit: z
        .integer()
        .min(1)
        .max(100)
        .describe("How many quests to print, at most 100. Defaults to 20.")
        .default(20),
      offset: z
        .integer()
        .min(0)
        .describe("How many quests to skip, for the next page.")
        .default(0),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ flags, print }) => {
      const context: LoreRefusalContext = {};
      await this.refusals.guard(context, async () => {
        const { projectId } = await this.projects.named(flags.project, context);
        // A handle is a member's id to `getQuests` (#Q4822); `me`, `none`
        // and `agent` go as they are.
        const assignee =
          flags.assignee && !["me", "none", "agent"].includes(flags.assignee)
            ? (await this.member(projectId, flags.assignee, false)).id
            : flags.assignee;

        // `getQuests` filters on the epic's global id, so a number is always
        // a lookup first.
        const epics = await Promise.all(
          (flags.epic ?? []).map((ref) =>
            this.epicApi.getEpicByNumber({
              params: { projectId, number: this.refs.epic(ref) },
            }),
          ),
        );
        // "none" is the sentinel `getQuests` reads as "under no epic".
        const epicId = [
          ...(flags.loose ? ["none"] : []),
          ...epics.map((epic) => epic.id),
        ].join(",");

        const page = await this.questApi.getQuests({
          params: { projectId },
          query: {
            size: flags.limit,
            offset: flags.offset,
            // Drafts are named or they stay out (#E178): `--status draft`
            // lists them, and `--epic` keeps that epic's own.
            ...(flags.status?.length ? { status: flags.status.join(",") } : {}),
            ...(flags.tag?.length ? { tag: flags.tag.join(",") } : {}),
            ...(epicId ? { epicId } : {}),
            ...(flags.search ? { search: flags.search } : {}),
            ...(assignee ? { assignee } : {}),
          },
        });

        if (flags.output === "json") {
          this.render.json(print, page);
          return;
        }

        this.render.list(
          print,
          page.content.map((quest) => ({
            handle: `Q${quest.shortId}`,
            title: quest.title,
            fields: [
              quest.metadata.status,
              quest.area,
              // Its owner, started or not (#E196).
              ...(quest.acceptedBy && !quest.acceptedAt
                ? ["assigned, not started"]
                : []),
              // The agent job working it (#Q4350).
              ...(quest.agentJobId
                ? [
                    [quest.agentName, `job ${quest.agentJobId.slice(0, 8)}`]
                      .filter(Boolean)
                      .join(" "),
                  ]
                : []),
            ],
          })),
          {
            offset: flags.offset,
            limit: flags.limit,
            total: page.page.totalElements,
          },
          "No quests match.",
        );
      });
    },
  });

  public readonly get = $command({
    name: "get",
    description:
      "Show one quest: its fields, description, objectives with their ids, and discussion",
    args: QuestCommand.REF_ARG,
    flags: z.object({ ...QuestCommand.PROJECT_FLAG, ...LoreOutput.FLAGS }),
    handler: async ({ args, flags, print }) => {
      const context: LoreRefusalContext = {};
      await this.refusals.guard(context, async () => {
        const shortId = this.refs.quest(args);
        const { projectId } = await this.projects.named(flags.project, context);

        const quest = await this.questApi.getQuestByShortId({
          params: { projectId, shortId },
        });
        // The discussion is where a correction to a quest lives, which is why
        // the MCP tool loads it too.
        const comments = await this.commentApi.listQuestComments({
          params: { id: quest.id },
          query: {},
        });
        const attachments = await this.questApi.listQuestAttachments({
          params: { id: quest.id },
        });
        // A quest in an epic with no pull request of its own shows the
        // epic's, as `quest_get` does (#Q3707).
        const epicPullRequests =
          !quest.pullRequests?.length && quest.epicId != null
            ? ((await this.epicApi.getEpicRefs({ params: { projectId } })).find(
                (epic) => epic.id === quest.epicId,
              )?.pullRequests ?? [])
            : [];
        const pullRequests = await this.withStates(
          projectId,
          quest.pullRequests?.length ? quest.pullRequests : epicPullRequests,
        );
        // Where its commits run (#E154), as `quest_get` carries it. A project
        // with no deploys answers nothing, not an error.
        const live = await this.liveApi
          .getQuestLiveness({ params: { projectId, number: shortId } })
          .then((answer) =>
            answer.instances.map((copy) => ({
              app: copy.app,
              env: copy.env,
              dirty: copy.dirty,
              ...(copy.since ? { since: copy.since } : {}),
            })),
          )
          .catch(() => undefined);

        if (flags.output === "json") {
          this.render.json(print, {
            ...quest,
            ...(quest.pullRequests?.length
              ? { pullRequests }
              : epicPullRequests.length
                ? { epicPullRequests: pullRequests }
                : {}),
            ...(live ? { live } : {}),
            comments,
            attachments,
          });
          return;
        }

        const { objectivesProgress } = quest.metadata;
        this.render.entity(print, {
          fields: [
            ["Quest", `Q${quest.shortId}`],
            ["Title", quest.title],
            ["Status", quest.metadata.status],
            ["Priority", quest.priority],
            ["Size", QuestCommand.SIZES[quest.size - 1]],
            ["Area", quest.area],
            ["Tags", quest.tags.join(", ")],
            ["Ready", quest.readyAt],
            ["Accepted", quest.acceptedAt],
            ["Agent job", quest.agentJobId],
            ["Agent", quest.agentJobId ? quest.agentName : undefined],
            ["Completed", quest.completedAt],
            [
              "Objectives",
              objectivesProgress.total
                ? `${objectivesProgress.completed} done, ${objectivesProgress.waived} waived, of ${objectivesProgress.total}`
                : undefined,
            ],
          ],
          body: quest.description,
          sections: [
            ...(quest.objectives.length
              ? [
                  {
                    title: "Objectives",
                    lines: quest.objectives.map((objective) =>
                      this.render.objective(objective),
                    ),
                  },
                ]
              : []),
            ...(quest.completionMessage
              ? [{ title: "Completed with", lines: [quest.completionMessage] }]
              : []),
            ...(quest.commits?.length
              ? [
                  {
                    title: "Commits",
                    lines: quest.commits.map(
                      (commit) =>
                        `${commit.sha.slice(0, 9)}  ${commit.message ?? ""}`,
                    ),
                  },
                ]
              : []),
            ...(live?.length
              ? [
                  {
                    title: "Live on",
                    lines: live.map(
                      (copy) =>
                        `${copy.app}/${copy.env}${copy.since ? `  since ${copy.since}` : ""}${copy.dirty ? "  (unverified: dirty build)" : ""}`,
                    ),
                  },
                ]
              : []),
            ...(pullRequests.length
              ? [
                  {
                    title: quest.pullRequests?.length
                      ? "Pull requests"
                      : "Pull requests (the epic's)",
                    lines: pullRequests.map(pullRequestLineOf),
                  },
                ]
              : []),
            ...(attachments.length
              ? [
                  {
                    title: "Attachments",
                    lines: attachments.map(
                      (file) =>
                        `${file.fileId}  ${file.name}  (${file.mimeType}, ${file.size} bytes)`,
                    ),
                  },
                ]
              : []),
            ...(comments.length
              ? [
                  {
                    title: "Discussion",
                    lines: comments.flatMap((comment, index) => [
                      ...(index > 0 ? [""] : []),
                      `${comment.createdAt}${comment.source ? `  (agent${comment.source.client ? `: ${comment.source.client}` : ""})` : ""}`,
                      comment.body,
                    ]),
                  },
                ]
              : []),
          ],
        });
      });
    },
  });

  public readonly create = $command({
    name: "create",
    description:
      "Create a quest, optionally filed into an epic and accepted in the same run",
    flags: z.object({
      ...QuestCommand.PROJECT_FLAG,
      title: z.text({ description: "What changes, in one line." }),
      area: z.text({
        maxLength: 48,
        description:
          "The part of the system it touches. Reuse an existing area's exact name: lore project info lists them.",
      }),
      priority: z
        .enum(["optional", "low", "medium", "high"])
        .describe("How urgent: optional, low, medium or high."),
      description: z
        .text({
          size: "rich",
          atFile: true,
          description: "Why, in Markdown.",
        })
        .optional(),
      size: z
        .integer()
        .min(1)
        .max(5)
        .describe("How big: 1 XS, 2 S, 3 M, 4 L, 5 XL. Defaults to 3.")
        .optional(),
      tag: z
        .array(z.text())
        .describe("A tag for the nature of the work: bug, feat, chore.")
        .optional(),
      objective: z
        .array(z.text({ size: "long" }))
        .describe("An objective, by its title, created unticked.")
        .optional(),
      epic: z
        .text({
          description:
            "File it into this epic, 45 or E45. The epic must be draft or ready, and ready with --accept. Into a draft epic the quest is a draft until the epic is marked ready.",
        })
        .optional(),
      accept: z
        .boolean()
        .describe(
          "Accept it too. A refused accept leaves the quest created and exits 1.",
        )
        .optional(),
      assignee: z
        .text({
          description:
            "Assign it to this member, by handle (lore project info lists them) or user id. It stays todo, theirs to start. Refused with --accept, which assigns it to you.",
        })
        .optional(),
      draft: z
        .boolean()
        .describe(
          "File it as a draft: not ready to be taken, which nobody can accept until lore quest ready. Work found in passing is filed to do instead, tagged needs-answer or needs-human when it waits on a person. Refused with --accept, and with --epic naming an epic that is not a draft.",
        )
        .optional(),
      "depends-on": z
        .text({
          description: "The quest that has to complete first: 12 or Q12.",
        })
        .optional(),
      "due-at": z
        .datetime()
        .describe("Its deadline, as an ISO 8601 datetime.")
        .optional(),
      feedback: z
        .text({
          description: "The feedback item it was promoted from: 120 or P120.",
        })
        .optional(),
      release: z
        .text({
          description:
            "The tag of the release it ships in. A published one is refused.",
        })
        .optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ flags, print }) => {
      const context: LoreRefusalContext = {};
      await this.refusals.guard(context, async () => {
        // Before any request: a draft is not ready to be taken.
        if (flags.draft && flags.accept) {
          throw new UsageError(
            "Nothing written: a draft is not ready to be taken, so it cannot be accepted. Drop --draft or --accept.",
          );
        }
        if (flags.assignee && flags.accept) {
          throw new UsageError(
            "Nothing written: --accept assigns the quest to you and starts it, and only its assignee starts a quest. Drop --assignee or --accept.",
          );
        }
        const { projectId } = await this.projects.named(flags.project, context);

        // Read first, so an unknown number or handle fails with nothing written.
        const assignee = flags.assignee
          ? await this.assignable(projectId, flags.assignee)
          : undefined;
        const epic = flags.epic
          ? await this.epicApi.getEpicByNumber({
              params: { projectId, number: this.refs.epic(flags.epic) },
            })
          : undefined;
        if (epic) {
          this.assertEpicTakes(epic, {
            accept: !!flags.accept,
            draft: !!flags.draft,
          });
        }
        const dependsOn = await this.dependsOn(projectId, flags["depends-on"]);
        const feedbackId = await this.feedbackId(projectId, flags.feedback);
        const releaseId = await this.releaseId(projectId, flags.release);

        const created = await this.questApi.createQuest({
          body: {
            projectId,
            ...(dependsOn != null ? { dependsOn } : {}),
            ...(feedbackId != null ? { feedbackId } : {}),
            ...(releaseId != null ? { releaseId } : {}),
            ...(flags["due-at"] ? { dueAt: flags["due-at"] } : {}),
            title: flags.title,
            area: flags.area,
            priority: flags.priority,
            description: flags.description,
            size: flags.size,
            tags: flags.tag,
            ...(flags.draft ? { draft: true } : {}),
            objectives: flags.objective?.map((title) => ({
              title,
              completed: false,
            })),
          },
        });
        const handle = `Q${created.shortId}`;

        const done: string[] = flags.draft ? ["as a draft"] : [];
        let subject: unknown = created;
        try {
          if (epic) {
            await this.epicApi.attachQuest({
              params: { id: epic.id },
              body: { questId: created.id },
            });
            done.push(`filed into E${epic.number}`);
          }
          if (assignee) {
            subject = await this.questApi.assignQuest({
              params: { id: created.id },
              body: { userId: assignee.id },
            });
            done.push(`assigned to ${assignee.username ?? assignee.id}`);
          }
          if (flags.accept) {
            subject = await this.questApi.acceptQuest({
              params: { id: created.id },
            });
            done.push("accepted");
          }
        } catch (error) {
          this.printWrite(
            print,
            flags.output,
            subject,
            `Created ${handle} ${created.title}${done.length ? `, ${done.join(", ")}` : ""}`,
          );
          const missed = [
            ...(epic && !done.includes(`filed into E${epic.number}`)
              ? [`file it into E${epic.number}`]
              : []),
            ...(assignee ? [`assign it to ${flags.assignee}`] : []),
            ...(flags.accept ? ["accept it"] : []),
          ];
          throw new CommandError(
            { exitCode: 1 },
            {
              message: `Created ${handle}, but did not ${missed.join(" or ")}: ${error instanceof Error ? error.message : String(error)}`,
              cause: error,
            },
          );
        }

        this.printWrite(
          print,
          flags.output,
          subject,
          `Created ${handle} ${created.title}${done.length ? `, ${done.join(", ")}` : ""}`,
        );
      });
    },
  });

  public readonly update = $command({
    name: "update",
    description:
      "Change a quest's title, description, area, priority, size or tags",
    args: QuestCommand.REF_ARG,
    flags: z.object({
      ...QuestCommand.PROJECT_FLAG,
      title: z.text({ description: "A new title." }).optional(),
      description: z
        .text({
          size: "rich",
          atFile: true,
          description: "A new description, in Markdown. Replaces the old one.",
        })
        .optional(),
      area: z.text({ maxLength: 48, description: "A new area." }).optional(),
      priority: z
        .enum(["optional", "low", "medium", "high"])
        .describe("A new priority: optional, low, medium or high.")
        .optional(),
      size: z
        .integer()
        .min(1)
        .max(5)
        .describe("A new size: 1 XS, 2 S, 3 M, 4 L, 5 XL.")
        .optional(),
      tag: z
        .array(z.text())
        .describe(
          "The quest's tags. REPLACES the whole set: pass every tag it should keep, or '[]' to clear them.",
        )
        .optional(),
      epic: z
        .text({
          description:
            "Move it into this epic, 45 or E45; 0 takes it out of its epic.",
        })
        .optional(),
      "depends-on": z
        .text({
          description:
            "The quest that has to complete first, 12 or Q12; 0 clears it.",
        })
        .optional(),
      "due-at": z
        .text({
          description: "A new deadline, ISO 8601. An empty string clears it.",
        })
        .optional(),
      objectives: z
        .text({
          // A JSON list of every objective: without a size it kept the
          // 255-character default and refused any real list (#Q3578).
          size: "rich",
          atFile: true,
          description:
            "The whole list as JSON, for rewording or reordering: it REPLACES the old one, so carry each surviving item's id. To tick one: lore quest objective set.",
        })
        .optional(),
      "completion-message": z
        .text({
          size: "rich",
          atFile: true,
          description:
            "Rewrite the summary left at completion. An empty string clears it.",
        })
        .optional(),
      feedback: z
        .text({
          description:
            "The feedback item it answers, 120 or P120; 0 unlinks it.",
        })
        .optional(),
      release: z
        .text({
          description:
            "Move it into the release with this tag. An empty string takes it out.",
        })
        .optional(),
      "expected-updated-at": z
        .text({
          description:
            "The updatedAt of your last read: an edit landed since is refused rather than overwritten.",
        })
        .optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print }) => {
      const context: LoreRefusalContext = {};
      await this.refusals.guard(context, async () => {
        const shortId = this.refs.quest(args);
        const fields = {
          ...(flags.title !== undefined ? { title: flags.title } : {}),
          ...(flags.description !== undefined
            ? { description: flags.description }
            : {}),
          ...(flags.area !== undefined ? { area: flags.area } : {}),
          ...(flags.priority !== undefined ? { priority: flags.priority } : {}),
          ...(flags.size !== undefined ? { size: flags.size } : {}),
          ...(flags.tag !== undefined ? { tags: flags.tag } : {}),
          ...(flags["due-at"] !== undefined
            ? { dueAt: flags["due-at"] || null }
            : {}),
          ...(flags.objectives !== undefined
            ? { objectives: this.objectiveList(flags.objectives) }
            : {}),
          ...(flags["completion-message"] !== undefined
            ? { completionMessage: flags["completion-message"] }
            : {}),
        };
        const changed = [
          ...Object.keys(fields),
          ...(flags["depends-on"] !== undefined ? ["depends-on"] : []),
          ...(flags.epic !== undefined ? ["epic"] : []),
          ...(flags.feedback !== undefined ? ["feedback"] : []),
          ...(flags.release !== undefined ? ["release"] : []),
        ];
        if (changed.length === 0) {
          throw new UsageError(
            "Nothing to update: pass at least one field to change, as lore quest update --help lists them.",
          );
        }

        const { projectId } = await this.projects.named(flags.project, context);

        const quest = await this.questApi.getQuestByShortId({
          params: { projectId, shortId },
        });
        const dependsOn = await this.dependsOn(projectId, flags["depends-on"]);
        const feedbackId = await this.feedbackId(projectId, flags.feedback);
        const releaseId = await this.releaseId(projectId, flags.release);

        const moveEpic = async () => {
          if (flags.epic === "0") {
            if (quest.epicId != null) {
              await this.epicApi.detachQuest({
                params: { id: quest.epicId, questId: quest.id },
              });
            }
          } else if (flags.epic !== undefined) {
            const epic = await this.epicApi.getEpicByNumber({
              params: { projectId, number: this.refs.epic(flags.epic) },
            });
            await this.epicApi.attachQuest({
              params: { id: epic.id },
              body: { questId: quest.id },
            });
          }
        };

        // The epic first, as `quest_update` does: it is a separate call that
        // can be refused on its own, and a refusal here writes nothing else.
        // ⚠️ Except with --expected-updated-at: a stale write has to be
        // refused before anything lands, and only the update checks it.
        const token = flags["expected-updated-at"];
        if (token === undefined) {
          await moveEpic();
        }

        const body = {
          ...fields,
          ...(dependsOn !== undefined ? { dependsOn } : {}),
          ...(feedbackId !== undefined ? { feedbackId } : {}),
          ...(releaseId !== undefined ? { releaseId } : {}),
        };
        let updated = Object.keys(body).length
          ? await this.questApi.updateQuestById({
              params: { id: quest.id },
              body: {
                ...body,
                ...(token !== undefined ? { expectedUpdatedAt: token } : {}),
              },
            })
          : await this.questApi.getQuestById({ params: { id: quest.id } });

        if (token !== undefined) {
          await moveEpic();
          updated = await this.questApi.getQuestById({
            params: { id: quest.id },
          });
        }

        this.printWrite(
          print,
          flags.output,
          updated,
          `Updated Q${quest.shortId}: ${changed.join(", ")}${flags.epic !== undefined ? `; now ${updated.metadata.status}` : ""}`,
        );
      });
    },
  });

  public readonly complete = $command({
    name: "complete",
    description:
      "Complete a quest in progress whose objectives are all ticked or waived",
    args: QuestCommand.REF_ARG,
    flags: z.object({
      ...QuestCommand.PROJECT_FLAG,
      message: z
        .text({
          size: "rich",
          atFile: true,
          description:
            "What was done, in Markdown: kept on the quest for the next reader.",
        })
        .optional(),
      waive: z
        .array(z.text({ size: "long" }))
        .describe(
          "Close an objective that was NOT done, as <id>=<reason>. A waiver records work not done: an objective that was done is ticked with lore quest objective set, never waived.",
        )
        .optional(),
      commit: z
        .array(z.text())
        .describe(
          "A commit that shipped the quest, by its sha (7 to 40 hex characters).",
        )
        .optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print }) => {
      const context: LoreRefusalContext = {};
      await this.refusals.guard(context, async () => {
        const shortId = this.refs.quest(args);
        // Both read before any call, so a typo is a usage error rather than
        // a 400 after the quest was looked up.
        const waive = (flags.waive ?? []).map((value) => this.waiver(value));
        const commits = (flags.commit ?? []).map((sha) => this.commitSha(sha));
        const { projectId } = await this.projects.named(flags.project, context);

        const quest = await this.questApi.getQuestByShortId({
          params: { projectId, shortId },
        });
        const completed = await this.questApi.completeQuest({
          params: { id: quest.id },
          body: {
            message: flags.message,
            ...(waive.length ? { waive } : {}),
            ...(commits.length ? { commits } : {}),
          },
        });

        this.printWrite(
          print,
          flags.output,
          completed,
          `Completed Q${quest.shortId} ${quest.title}`,
        );
      });
    },
  });

  public readonly accept = $command({
    name: "accept",
    description:
      "Accept a quest, to start working on it: it is assigned to you",
    args: QuestCommand.REF_ARG,
    flags: z.object({ ...QuestCommand.PROJECT_FLAG, ...LoreOutput.FLAGS }),
    handler: async ({ args, flags, print }) => {
      const context: LoreRefusalContext = {};
      await this.refusals.guard(context, async () => {
        const shortId = this.refs.quest(args);
        const { projectId } = await this.projects.named(flags.project, context);

        const quest = await this.questApi.getQuestByShortId({
          params: { projectId, shortId },
        });
        // No special case for a quest already in progress, a draft, or an
        // epic that is a draft: the server says why, in its own words, and
        // what to run instead, and the command does not guess.
        const accepted = await this.questApi.acceptQuest({
          params: { id: quest.id },
        });

        this.printWrite(
          print,
          flags.output,
          accepted,
          `Accepted Q${quest.shortId} ${quest.title}`,
        );
      });
    },
  });

  public readonly ready = $command({
    name: "ready",
    description:
      "Mark a loose draft ready: it becomes todo and can be accepted. An epic's quests become ready with their epic (lore epic set status)",
    args: QuestCommand.REF_ARG,
    flags: z.object({ ...QuestCommand.PROJECT_FLAG, ...LoreOutput.FLAGS }),
    handler: async ({ args, flags, print }) => {
      await this.transition(args, flags, print, "Marked ready", (id) =>
        this.questApi.readyQuest({ params: { id } }),
      );
    },
  });

  public readonly draft = $command({
    name: "draft",
    description:
      "Mark a loose todo quest as a draft: not ready to be taken until lore quest ready. An epic's quests follow their epic (lore epic set status)",
    args: QuestCommand.REF_ARG,
    flags: z.object({ ...QuestCommand.PROJECT_FLAG, ...LoreOutput.FLAGS }),
    handler: async ({ args, flags, print }) => {
      await this.transition(args, flags, print, "Marked draft", (id) =>
        this.questApi.draftQuest({ params: { id } }),
      );
    },
  });

  public readonly objectiveSet = $command({
    name: "set",
    description:
      "Tick an objective of a quest in progress, or untick it with --no-completed",
    args: QuestCommand.REF_ARG,
    flags: z.object({
      ...QuestCommand.PROJECT_FLAG,
      objective: z
        .integer()
        .min(0)
        .describe(
          "The objective's id, the number lore quest get prints beside it.",
        ),
      completed: z
        .boolean()
        .describe(
          "The state to leave it in: ticked by default, --no-completed to untick. A state it already has changes nothing and exits 0. The quest is read, then the objective flipped only if it differs; a write landing between the two is not detected.",
        )
        .default(true),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print }) => {
      const context: LoreRefusalContext = {};
      await this.refusals.guard(context, async () => {
        const shortId = this.refs.quest(args);
        const { projectId } = await this.projects.named(flags.project, context);

        const quest = await this.questApi.getQuestByShortId({
          params: { projectId, shortId },
        });
        const target = quest.objectives.find(
          (objective) => objective.id === flags.objective,
        );
        if (!target) {
          const ids = quest.objectives.map(
            (objective) => `${objective.id} (${objective.title})`,
          );
          throw new UsageError(
            `Q${quest.shortId} has no objective ${flags.objective}. ${ids.length ? `Its objectives: ${ids.join(", ")}.` : "It has no objectives."}`,
          );
        }

        const word = flags.completed ? "ticked" : "unticked";
        // ⚠️ `completeObjective` FLIPS; it does not set. Calling it on a state
        // that already matches would undo the very tick a retry is repeating.
        if (target.completed === flags.completed) {
          this.printWrite(
            print,
            flags.output,
            quest,
            `Objective ${target.id} of Q${quest.shortId} is already ${word}: ${target.title}`,
          );
          return;
        }

        const updated = await this.questApi.completeObjective({
          params: { id: quest.id },
          body: { objectiveId: target.id },
        });

        this.printWrite(
          print,
          flags.output,
          updated,
          `${flags.completed ? "Ticked" : "Unticked"} objective ${target.id} of Q${quest.shortId}: ${target.title}`,
        );
      });
    },
  });

  public readonly commentAdd = $command({
    name: "add",
    description: "Leave a comment on a quest",
    args: QuestCommand.REF_ARG,
    flags: z.object({
      ...QuestCommand.PROJECT_FLAG,
      body: z.text({
        size: "rich",
        atFile: true,
        description:
          "The comment, in Markdown. An @handle reaches that project member's inbox.",
      }),
      as: z
        .text({
          description:
            "Your name if you are an agent, e.g. claude-code: the comment shows as agent-written instead of as this account's owner.",
        })
        .optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print }) => {
      const context: LoreRefusalContext = {};
      await this.refusals.guard(context, async () => {
        const shortId = this.refs.quest(args);
        const { projectId } = await this.projects.named(flags.project, context);

        const quest = await this.questApi.getQuestByShortId({
          params: { projectId, shortId },
        });
        const comment = await this.commentApi.createQuestComment({
          params: { id: quest.id },
          body: {
            body: flags.body,
            ...(flags.as
              ? { source: { kind: "cli" as const, client: flags.as } }
              : {}),
          },
        });

        this.render.written(
          print,
          flags.output,
          comment,
          `Commented on Q${quest.shortId}`,
        );
      });
    },
  });

  public readonly comment = $command({
    name: "comment",
    description: "A quest's discussion: add a comment",
    children: [this.commentAdd],
    handler: async ({ help }) => {
      help();
    },
  });

  public readonly commitAdd = $command({
    name: "add",
    description: "Record a commit against a quest, completed ones included",
    args: QuestCommand.REF_ARG,
    flags: z.object({
      ...QuestCommand.PROJECT_FLAG,
      sha: z.text({ description: "The commit, 7 to 40 hex characters." }),
      message: z
        .text({ maxLength: 500, description: "The commit's subject line." })
        .optional(),
      repo: z
        .text({
          maxLength: 200,
          description: "Which repository, e.g. alepha-dev/alepha.",
        })
        .optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print }) => {
      const context: LoreRefusalContext = {};
      await this.refusals.guard(context, async () => {
        const shortId = this.refs.quest(args);
        const { sha } = this.commitSha(flags.sha);
        const { projectId } = await this.projects.named(flags.project, context);

        const quest = await this.questApi.getQuestByShortId({
          params: { projectId, shortId },
        });
        const updated = await this.questApi.addQuestCommit({
          params: { id: quest.id },
          body: { sha, message: flags.message, repo: flags.repo },
        });

        this.render.written(
          print,
          flags.output,
          updated,
          `Recorded ${sha.slice(0, 9)} on Q${quest.shortId}`,
        );
      });
    },
  });

  public readonly commit = $command({
    name: "commit",
    description: "What shipped for a quest: record a commit",
    children: [this.commitAdd],
    handler: async ({ help }) => {
      help();
    },
  });

  /**
   * The figures of a usage entry, one flag each, as `quest_usage_add`'s
   * params. With none of them, the command measures instead.
   */
  protected static readonly USAGE_FLAGS = {
    agent: z
      .text({
        maxLength: 64,
        description:
          "The agent: claude, copilot, gemini-cli, antigravity, codex, or another id. Measuring: which agent's log to read (default: the most recent session in this directory).",
      })
      .optional(),
    model: z
      .text({ maxLength: 128, description: "The model the figures are for." })
      .optional(),
    inputTokens: z
      .integer()
      .min(0)
      .describe("Fresh input tokens, the cache's excluded.")
      .optional(),
    outputTokens: z.integer().min(0).describe("Output tokens.").optional(),
    cacheReadTokens: z
      .integer()
      .min(0)
      .describe("Input tokens read from the prompt cache.")
      .optional(),
    cacheWriteTokens: z
      .integer()
      .min(0)
      .describe("Input tokens written to the prompt cache.")
      .optional(),
    requests: z
      .integer()
      .min(0)
      .describe("Requests, for an agent billed by the request.")
      .optional(),
    turns: z.integer().min(0).describe("Agent turns.").optional(),
    durationSec: z
      .integer()
      .min(0)
      .describe("Wall time spent on the quest, in seconds.")
      .optional(),
    costUsd: z
      .number()
      .min(0)
      .describe(
        "Dollars, only when the agent or its account said so, with --cost-kind.",
      )
      .optional(),
    costKind: z
      .enum(["billed", "api-equivalent", "unknown"])
      .describe("What --cost-usd is: billed or api-equivalent.")
      .optional(),
    source: z
      .enum(["measured", "self-reported"])
      .describe(
        "With figures: measured (read from a log) or self-reported (what you believe, shown as approximate). Without figures the command measures.",
      )
      .optional(),
  };

  public readonly usageAdd = $command({
    name: "add",
    description:
      "Record what working a quest cost. With no figures, measures it from this session's own log: the agent's calls since the quest was accepted, one entry per model",
    args: QuestCommand.REF_ARG,
    flags: z.object({
      ...QuestCommand.PROJECT_FLAG,
      ...QuestCommand.USAGE_FLAGS,
      session: z
        .text({
          description:
            "The session log to read, instead of the most recent one of this directory. Antigravity's is only read this way.",
        })
        .optional(),
      since: z
        .datetime()
        .describe(
          "Count calls from then, as an ISO 8601 datetime, instead of since the quest was accepted.",
        )
        .optional(),
      dryRun: z
        .boolean()
        .describe("Print what would be recorded, and record nothing.")
        .optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print }) => {
      const context: LoreRefusalContext = {};
      await this.refusals.guard(context, async () => {
        const shortId = this.refs.quest(args);
        const { projectId } = await this.projects.named(flags.project, context);

        const quest = await this.questApi.getQuestByShortId({
          params: { projectId, shortId },
        });
        const explicit = [
          flags.inputTokens,
          flags.outputTokens,
          flags.cacheReadTokens,
          flags.cacheWriteTokens,
          flags.requests,
          flags.turns,
          flags.durationSec,
          flags.costUsd,
        ].some((it) => it !== undefined);

        if (!explicit) {
          await this.measureUsage(quest, flags, print);
          return;
        }
        if (!flags.agent || !flags.source) {
          throw new UsageError(
            "Figures need --agent and --source (measured or self-reported). Leave the figures out to measure this session's log.",
          );
        }
        const body = {
          agent: flags.agent,
          model: flags.model,
          inputTokens: flags.inputTokens,
          outputTokens: flags.outputTokens,
          cacheReadTokens: flags.cacheReadTokens,
          cacheWriteTokens: flags.cacheWriteTokens,
          requests: flags.requests,
          turns: flags.turns,
          durationSec: flags.durationSec,
          costUsd: flags.costUsd,
          costKind: flags.costKind,
          source: flags.source,
        };
        if (flags.dryRun) {
          this.render.written(
            print,
            flags.output,
            [body],
            `Would record ${body.source} usage of ${body.agent} on Q${quest.shortId}`,
          );
          return;
        }
        const entry = await this.usageApi.addQuestUsage({
          params: { id: quest.id },
          body,
        });

        this.render.written(
          print,
          flags.output,
          entry,
          `Recorded ${entry.source} usage of ${entry.agent}${entry.model ? ` (${entry.model})` : ""} on Q${quest.shortId}`,
        );
      });
    },
  });

  /**
   * Measures a quest's usage from the session's own log (#Q5137): the calls
   * after the last one counted in that log and since the quest was accepted
   * (or `--since`), one `measured` entry per model. Only the sums leave the
   * machine, never the log. Nothing measured, nothing recorded: no zeros.
   */
  protected async measureUsage(
    quest: { id: number; shortId: number; acceptedAt?: string | null },
    flags: {
      agent?: string;
      session?: string;
      since?: string;
      dryRun?: boolean;
      source?: string;
      output: string;
    },
    print: Parameters<LoreOutput["written"]>[0],
  ): Promise<void> {
    if (flags.source === "self-reported") {
      throw new UsageError(
        "A self-reported entry carries its figures (--output-tokens, --cost-usd, ...): nothing is measured for it.",
      );
    }
    const agents = ["claude", "copilot", "gemini-cli", "antigravity"] as const;
    const named = flags.agent as (typeof agents)[number] | undefined;
    if (named && !agents.includes(named)) {
      throw new CommandError(
        `Lore reads no local log of ${named}: record what it cost with figures and --source self-reported, only if it shows them.`,
      );
    }
    const cwd = process.cwd();
    const found = flags.session
      ? {
          agent: named ?? this.sessionLocator.agentOf(flags.session),
          path: flags.session,
        }
      : named === "antigravity"
        ? undefined
        : await this.sessionLocator.find(cwd, named);
    if (!found?.agent) {
      throw new CommandError(
        named === "antigravity"
          ? "Antigravity's logs do not say which directory a conversation worked in: pass its transcript with --session (brain/<conversation>/.system_generated/logs/transcript_full.jsonl)."
          : `No ${named ?? "Claude Code, Copilot CLI or Gemini CLI"} session log found for ${cwd}: pass one with --session, or, only when nothing can be measured, record figures with --source self-reported.`,
      );
    }
    // The session's log and its subagents', one timeline: the high-water
    // mark is the last call counted across them.
    const records = [];
    for (const log of await this.sessionLocator.logsOf(
      found.agent,
      found.path,
    )) {
      records.push(
        ...this.usageReader.read(found.agent, await this.fs.readTextFile(log)),
      );
    }
    records.sort((a, b) => (a.at ?? "").localeCompare(b.at ?? ""));
    const mark = await this.highWater.get(found.path);
    const since = flags.since ?? quest.acceptedAt ?? undefined;
    const counted = this.usageReader.window(records, {
      after: mark,
      since,
    });
    const totals = this.usageReader.sum(counted);
    if (totals.length === 0) {
      this.render.written(
        print,
        flags.output,
        [],
        `Nothing to record on Q${quest.shortId}: no model call in ${found.path} after the last one counted${since ? ` and since ${since}` : ""}.`,
      );
      return;
    }
    const times = counted
      .map((it) => (it.at ? Date.parse(it.at) : Number.NaN))
      .filter((it) => Number.isFinite(it));
    const durationSec =
      times.length > 1
        ? Math.round((Math.max(...times) - Math.min(...times)) / 1000)
        : undefined;
    const bodies = totals.map((total, index) => ({
      agent: found.agent as string,
      ...(total.model ? { model: total.model } : {}),
      inputTokens: total.inputTokens,
      outputTokens: total.outputTokens,
      cacheReadTokens: total.cacheReadTokens,
      cacheWriteTokens: total.cacheWriteTokens,
      // The session's span rides on its first entry only.
      ...(index === 0 && durationSec !== undefined ? { durationSec } : {}),
      source: "measured" as const,
    }));
    const line = (verb: string) =>
      `${verb} ${bodies.length} measured ${bodies.length === 1 ? "entry" : "entries"} on Q${quest.shortId} from ${counted.length} calls of ${found.agent}: ${totals
        .map(
          (it) =>
            `${it.model ?? "unknown model"} ${it.inputTokens} in, ${it.outputTokens} out, ${it.cacheReadTokens} cache read, ${it.cacheWriteTokens} cache write`,
        )
        .join("; ")}`;
    if (flags.dryRun) {
      this.render.written(print, flags.output, bodies, line("Would record"));
      return;
    }
    const last = counted[counted.length - 1]!;
    const saveMark = () =>
      this.highWater.set(found.path, {
        id: last.id,
        ...(last.at ? { at: last.at } : {}),
      });
    const entries = [];
    for (const body of bodies) {
      try {
        entries.push(
          await this.usageApi.addQuestUsage({ params: { id: quest.id }, body }),
        );
      } catch (error) {
        // Some entries went in: the calls are marked counted all the same,
        // so a rerun never records them twice; the rest is said, not lost
        // silently.
        if (entries.length > 0) await saveMark();
        throw new CommandError(
          `Recorded ${entries.map((it) => it.model ?? it.agent).join(", ") || "nothing"} on Q${quest.shortId}, then failed on ${body.model ?? body.agent}: ${error instanceof Error ? error.message : String(error)}${entries.length > 0 ? ". Its calls are marked counted: record that model by hand with figures if it matters." : ""}`,
        );
      }
    }
    await saveMark();
    this.render.written(print, flags.output, entries, line("Recorded"));
  }

  public readonly usage = $command({
    name: "usage",
    description: "What working a quest cost: record a usage entry",
    children: [this.usageAdd],
    handler: async ({ help }) => {
      help();
    },
  });

  public readonly pullRequestAdd = $command({
    name: "add",
    description:
      "Record a pull request against a quest, completed ones included. A quest in an epic shows the epic's instead",
    args: QuestCommand.REF_ARG,
    flags: z.object({
      ...QuestCommand.PROJECT_FLAG,
      ...pullRequestFlags,
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print }) => {
      const context: LoreRefusalContext = {};
      await this.refusals.guard(context, async () => {
        const shortId = this.refs.quest(args);
        const { projectId } = await this.projects.named(flags.project, context);

        const quest = await this.questApi.getQuestByShortId({
          params: { projectId, shortId },
        });
        const updated = await this.questApi.addQuestPullRequest({
          params: { id: quest.id },
          body: pullRequestBodyOf(flags),
        });

        this.render.written(
          print,
          flags.output,
          updated,
          `Recorded ${pullRequestLabelOf(flags)} on Q${quest.shortId}`,
        );
      });
    },
  });

  public readonly pullRequest = $command({
    name: "pull-request",
    description: "What a quest shipped through: record a pull request",
    children: [this.pullRequestAdd],
    handler: async ({ help }) => {
      help();
    },
  });

  public readonly hold = $command({
    name: "hold",
    description: "Put a quest on hold: it is blocked on something outside it",
    args: QuestCommand.REF_ARG,
    flags: z.object({
      ...QuestCommand.PROJECT_FLAG,
      reason: z.text({
        size: "rich",
        atFile: true,
        description:
          "What it is waiting on, posted to its discussion. Mention who you are waiting on with @handle.",
      }),
      until: z
        .datetime()
        .describe(
          "When the hold lifts on its own, as an ISO 8601 datetime: the quest then goes back to To do",
        )
        .optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print }) => {
      await this.transition(args, flags, print, "Held", (id) =>
        this.questApi.holdQuest({
          params: { id },
          body: {
            reason: flags.reason,
            ...(flags.until ? { until: flags.until } : {}),
          },
        }),
      );
    },
  });

  public readonly unhold = $command({
    name: "unhold",
    description: "Lift a hold: the quest gets its previous status back",
    args: QuestCommand.REF_ARG,
    flags: z.object({ ...QuestCommand.PROJECT_FLAG, ...LoreOutput.FLAGS }),
    handler: async ({ args, flags, print }) => {
      await this.transition(args, flags, print, "Unheld", (id) =>
        this.questApi.unholdQuest({ params: { id } }),
      );
    },
  });

  public readonly shelve = $command({
    name: "shelve",
    description:
      "Set a quest aside as out of scope, without deleting it; an accepted one is unassigned in the same step",
    args: QuestCommand.REF_ARG,
    flags: z.object({ ...QuestCommand.PROJECT_FLAG, ...LoreOutput.FLAGS }),
    handler: async ({ args, flags, print }) => {
      await this.transition(args, flags, print, "Shelved", (id) =>
        this.questApi.shelveQuest({ params: { id } }),
      );
    },
  });

  public readonly unshelve = $command({
    name: "unshelve",
    description:
      "Bring a shelved quest back: todo, or draft if it was a draft before",
    args: QuestCommand.REF_ARG,
    flags: z.object({ ...QuestCommand.PROJECT_FLAG, ...LoreOutput.FLAGS }),
    handler: async ({ args, flags, print }) => {
      await this.transition(args, flags, print, "Unshelved", (id) =>
        this.questApi.unshelveQuest({ params: { id } }),
      );
    },
  });

  public readonly assign = $command({
    name: "assign",
    description:
      "Assign a quest to a member, yourself included: a todo quest stays todo, theirs to start",
    args: z.tuple([
      QuestCommand.REF_ARG,
      z.text({
        title: "member",
        description:
          "The member, by handle (lore project info lists them, @ optional) or user id.",
      }),
    ]),
    flags: z.object({ ...QuestCommand.PROJECT_FLAG, ...LoreOutput.FLAGS }),
    handler: async ({ args, flags, print }) => {
      const [ref, handle] = args;
      await this.transition(
        ref,
        flags,
        print,
        `Assigned to ${handle.replace(/^@/, "")}:`,
        async (id, projectId) => {
          const member = await this.assignable(projectId, handle);
          return await this.questApi.assignQuest({
            params: { id },
            body: { userId: member.id },
          });
        },
      );
    },
  });

  public readonly unassign = $command({
    name: "unassign",
    description:
      "Send a quest back to the backlog as todo, nobody's; --keep-assignee only stops it",
    args: QuestCommand.REF_ARG,
    flags: z.object({
      ...QuestCommand.PROJECT_FLAG,
      "keep-assignee": z
        .boolean()
        .describe(
          "Clear only the start: the quest goes back to todo, still its assignee's, with their reminder.",
        )
        .optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print }) => {
      const keep = !!flags["keep-assignee"];
      await this.transition(
        args,
        flags,
        print,
        keep ? "Stopped" : "Unassigned",
        (id) =>
          this.questApi.unassignQuest({
            params: { id },
            query: keep ? { keepAssignee: true } : {},
          }),
      );
    },
  });

  public readonly reminderSet = $command({
    name: "set",
    description:
      "Set or clear your reminder on a quest you hold: daily, weekly, monthly, or off",
    args: QuestCommand.REF_ARG,
    flags: z.object({
      ...QuestCommand.PROJECT_FLAG,
      interval: z
        .enum(["daily", "weekly", "monthly", "off"])
        .describe("daily, weekly or monthly; off clears it."),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print }) => {
      await this.transition(
        args,
        flags,
        print,
        flags.interval === "off" ? "Reminder cleared on" : "Reminder set on",
        (id) =>
          this.questApi.setQuestReminder({
            params: { id },
            body: {
              interval: flags.interval === "off" ? null : flags.interval,
            },
          }),
      );
    },
  });

  /**
   * `lore quest reminder set`, by the naming rule: `quest_reminder_set`.
   * Declared after its child.
   */
  public readonly reminder = $command({
    name: "reminder",
    description: "Your reminder on a quest you hold: set or clear it",
    children: [this.reminderSet],
    handler: async ({ help }) => {
      help();
    },
  });

  public readonly delete = $command({
    name: "delete",
    description: "Delete a quest for good; to keep the record, shelve it",
    args: QuestCommand.REF_ARG,
    flags: z.object({
      ...QuestCommand.PROJECT_FLAG,
      yes: z
        .boolean()
        .describe("Required: a delete cannot be undone.")
        .optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print }) => {
      const shortId = this.refs.quest(args);
      if (!flags.yes) {
        throw new UsageError(
          `Nothing deleted: Q${shortId} would go for good. Pass --yes to delete it.`,
        );
      }
      await this.transition(args, flags, print, "Deleted", (id) =>
        this.questApi.deleteQuest({ params: { id } }),
      );
    },
  });

  public readonly tags = $command({
    name: "tags",
    description: "List the tags a project's quests use",
    flags: z.object({ ...QuestCommand.PROJECT_FLAG, ...LoreOutput.FLAGS }),
    handler: async ({ flags, print }) => {
      const context: LoreRefusalContext = {};
      await this.refusals.guard(context, async () => {
        const { projectId } = await this.projects.named(flags.project, context);

        const tags = await this.questApi.listQuestTags({
          query: { projectId },
        });

        if (flags.output === "json") {
          this.render.json(print, tags);
          return;
        }
        print(tags.length ? tags.join("\n") : "No tags yet.");
      });
    },
  });

  public readonly attachmentGet = $command({
    name: "get",
    description:
      "Read a file attached to a quest: text is printed, --out saves anything",
    args: QuestCommand.REF_ARG,
    flags: z.object({
      ...QuestCommand.PROJECT_FLAG,
      attachment: z
        .uuid()
        .describe("The file's id, as lore quest get lists it."),
      out: z
        .text({ description: "Save the file here instead of printing it." })
        .optional(),
    }),
    handler: async ({ args, flags, print, root }) => {
      const context: LoreRefusalContext = {};
      await this.refusals.guard(context, async () => {
        const shortId = this.refs.quest(args);
        const { projectId } = await this.projects.named(flags.project, context);

        const quest = await this.questApi.getQuestByShortId({
          params: { projectId, shortId },
        });
        const file = await this.questApi.getQuestAttachment({
          params: { id: quest.id, fileId: flags.attachment },
        });
        const bytes = Buffer.from(file.data, "base64");

        if (flags.out) {
          const path = this.fs.resolve(root, flags.out);
          await this.fs.writeFile(path, bytes);
          this.render.write(print, `Saved ${file.name} to ${path}`);
          return;
        }

        if (QuestCommand.TEXT_LIKE.test(file.mimeType)) {
          print(bytes.toString("utf8"));
          return;
        }

        throw new UsageError(
          `${file.name} is ${file.mimeType} (${file.size} bytes), which does not print. Pass --out <path> to save it.`,
        );
      });
    },
  });

  public readonly attachment = $command({
    name: "attachment",
    description: "A quest's files: read one. lore attachments push adds them",
    children: [this.attachmentGet],
    handler: async ({ help }) => {
      help();
    },
  });

  /**
   * `lore quest objective set`, named by the rule the help teaches:
   * `quest_objective_set` is `lore quest objective set`. Declared after its
   * child, like every parent here.
   */
  public readonly objective = $command({
    name: "objective",
    description: "A quest's objectives: tick or untick one",
    children: [this.objectiveSet],
    handler: async ({ help }) => {
      help();
    },
  });

  /**
   * ⚠️ Declared after its children. `CliProvider.findCommand` resolves by
   * `findLast`, so a second class declaring `quest` would shadow this one
   * silently.
   */
  public readonly landed = $command({
    name: "landed",
    description:
      "Mark a landing quest landed, or every landing quest of an epic (E3): its work reached the default branch without Lore seeing its pull request merge. Refused to an agent job's key",
    args: z.text({
      title: "ref",
      description:
        "The quest (12, Q12 or '#Q12') or the epic (E3). Quote #Q12: unquoted, a shell reads # as a comment.",
    }),
    flags: z.object({ ...QuestCommand.PROJECT_FLAG, ...LoreOutput.FLAGS }),
    handler: async ({ args, flags, print }) => {
      if (!/^#?e/i.test(args.trim())) {
        await this.transition(args, flags, print, "Marked landed", (id) =>
          this.questApi.markQuestLanded({ params: { id } }),
        );
        return;
      }
      const context: LoreRefusalContext = {};
      await this.refusals.guard(context, async () => {
        const number = this.refs.epic(args);
        const { projectId } = await this.projects.named(flags.project, context);
        const target = await this.epicApi.getEpicByNumber({
          params: { projectId, number },
        });
        const landed = await this.epicApi.markEpicLanded({
          params: { id: target.id },
        });
        this.render.written(
          print,
          flags.output,
          landed,
          `Marked E${number}'s landing quests landed (epic ${landed.status})`,
        );
      });
    },
  });

  public readonly quest = $command({
    name: "quest",
    description:
      "A project's quests: list, read, create, update, accept, mark ready or draft, tick, comment, record commits and pull requests, hold, shelve, complete, mark landed and delete them",
    children: [
      this.list,
      this.get,
      this.create,
      this.update,
      this.accept,
      this.ready,
      this.draft,
      this.objective,
      this.comment,
      this.commit,
      this.pullRequest,
      this.usage,
      this.hold,
      this.unhold,
      this.shelve,
      this.unshelve,
      this.assign,
      this.unassign,
      this.reminder,
      this.complete,
      this.landed,
      this.delete,
      this.tags,
      this.attachment,
    ],
    handler: async ({ help }) => {
      help();
    },
  });

  /**
   * One quest, one action on its id: look it up, act, say so. The server
   * decides whether the move is allowed, and refuses in its own words.
   */
  protected async transition(
    ref: string,
    flags: { project?: string; output: string },
    print: (message?: string) => void,
    verb: string,
    act: (id: number, projectId: number) => Promise<unknown>,
  ): Promise<void> {
    const context: LoreRefusalContext = {};
    await this.refusals.guard(context, async () => {
      const shortId = this.refs.quest(ref);
      const { projectId } = await this.projects.named(flags.project, context);

      const quest = await this.questApi.getQuestByShortId({
        params: { projectId, shortId },
      });
      const subject = await act(quest.id, projectId);

      this.render.written(
        print,
        flags.output,
        subject,
        `${verb} Q${quest.shortId} ${quest.title}`,
      );
    });
  }

  /**
   * The member a quest can be assigned to (#E196), by handle (`username`,
   * `@` optional) or user id, among the members the assignee picker lists;
   * anybody else is refused with the members who can be, before anything is
   * written.
   */
  protected async assignable(
    projectId: number,
    handle: string,
  ): Promise<{ id: string; username?: string }> {
    return await this.member(projectId, handle, true);
  }

  /**
   * The member `handle` names, refused with who the members are when it
   * names nobody; with `assignable`, refused too when their rank cannot work
   * quests.
   */
  protected async member(
    projectId: number,
    handle: string,
    assignable: boolean,
  ): Promise<{ id: string; username?: string }> {
    const members = await this.projectApi.getProjectUsers({
      params: { id: projectId },
      query: { assignable: true },
    });
    const wanted = handle.trim().replace(/^@/, "").toLowerCase();
    const found = members.find(
      (member) =>
        member.id.toLowerCase() === wanted ||
        member.username?.toLowerCase() === wanted,
    );
    if (found && (!assignable || found.assignable)) return found;
    const who = members
      .filter((member) => !assignable || member.assignable)
      .map((member) => member.username ?? member.id)
      .join(", ");
    throw new UsageError(
      found
        ? `Cannot assign to ${handle}: their rank in this project cannot work on quests. Members who can: ${who || "none"}.`
        : `No member of this project is named ${handle}. Members who can be assigned a quest: ${who || "none"} (lore project info lists them).`,
    );
  }

  /**
   * `--feedback` as `feedbackId` takes it: absent leaves it alone, `0` unlinks
   * it, and a number is read first, so a wrong one writes nothing.
   */
  protected async feedbackId(
    projectId: number,
    ref: string | undefined,
  ): Promise<number | null | undefined> {
    if (ref === undefined) return undefined;
    if (ref === "0") return null;
    const { id } = await this.feedbackApi.getFeedbackByShortId({
      params: { projectId, shortId: this.refs.feedback(ref) },
    });
    return id;
  }

  /**
   * `--release` as `releaseId` takes it: absent leaves it alone, an empty
   * string takes the quest out, and a tag no release carries is refused.
   */
  protected async releaseId(
    projectId: number,
    tag: string | undefined,
  ): Promise<number | null | undefined> {
    if (tag === undefined) return undefined;
    if (tag === "") return null;
    const releases = await this.releaseApi.getReleases({
      params: { projectId },
    });
    const release = releases.find((it) => it.tag === tag);
    if (!release) {
      throw new UsageError(`Release '${tag}' not found in this project`);
    }
    return release.id;
  }

  /**
   * `--objectives`, which replaces the list and so is refused when it is not
   * one, before anything is read or written.
   */
  protected objectiveList(value: string): Array<{
    id?: number;
    title: string;
    completed: boolean;
  }> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(value);
    } catch (error) {
      throw new UsageError(
        `--objectives is not JSON: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (!Array.isArray(parsed)) {
      throw new UsageError("--objectives has to be a JSON array.");
    }
    return parsed;
  }

  /**
   * `--depends-on` as `dependsOn` takes it: absent leaves it alone, `0` clears
   * it, and a number is read first, so a wrong one fails with nothing written.
   */
  protected async dependsOn(
    projectId: number,
    ref: string | undefined,
  ): Promise<number | null | undefined> {
    if (ref === undefined) return undefined;
    if (ref === "0") return null;
    const predecessor = await this.questApi.getQuestByShortId({
      params: { projectId, shortId: this.refs.quest(ref) },
    });
    return predecessor.id;
  }

  /**
   * `--waive <id>=<reason>`, as `completeQuest` takes it.
   */
  protected waiver(value: string): { objectiveId: number; reason: string } {
    const match = /^(\d+)=(.*)$/s.exec(value);
    const reason = match?.[2].trim() ?? "";
    if (!match || !reason) {
      throw new UsageError(
        `--waive takes <id>=<reason>, an objective id and why it was not done; got '${value}'.`,
      );
    }
    return { objectiveId: Number(match[1]), reason };
  }

  /**
   * `--commit <sha>`, validated by the action's own rule, so a typo is a
   * usage error rather than a 400.
   */
  protected commitSha(sha: string): { sha: string } {
    if (!/^[0-9a-f]{7,40}$/i.test(sha)) {
      throw new UsageError(
        `--commit takes a sha of 7 to 40 hex characters; got '${sha}'.`,
      );
    }
    return { sha };
  }

  /**
   * A write, in the format asked for: the subject's response as JSON, or one
   * line for a human.
   */
  protected printWrite(
    print: (message?: string) => void,
    output: string,
    subject: unknown,
    line: string,
  ): void {
    if (output === "json") {
      this.render.json(print, subject);
      return;
    }
    this.render.write(print, line);
  }

  /**
   * Refuse, before anything is written, what the epic's status already says
   * the server will refuse: a quest is filed into an epic only while it is
   * `draft` or `ready`, accepted only while it is `ready` or `in_progress`,
   * and filed as a draft only into a draft epic, whose status decides for its
   * quests (#E178 review, items 7 and 23). The one source of these sentences:
   * `quest_create` reads the same rules off `QuestDraftService` on the
   * server, which this package cannot import.
   *
   * ⚠️ A draft epic's refusal does not tell the caller to mark it ready.
   * Whether a plan is finished is the owner's call.
   */
  protected assertEpicTakes(
    epic: { number: number; status: string },
    asked: { accept: boolean; draft: boolean },
  ): void {
    if (epic.status !== "draft" && epic.status !== "ready") {
      throw new CommandError(
        { exitCode: 1 },
        {
          message: `Nothing written: E${epic.number} is ${epic.status}, and a quest is filed into an epic only while it is draft or ready. File it in another epic, or add an objective to a quest already in this one.`,
        },
      );
    }
    if (asked.draft && epic.status !== "draft") {
      throw new CommandError(
        { exitCode: 1 },
        {
          message: `Nothing written: E${epic.number} is ${epic.status}, so its quests are todo, and its status decides. Leave out --draft, or file it as a loose draft without --epic.`,
        },
      );
    }
    if (asked.accept && epic.status === "draft") {
      throw new CommandError(
        { exitCode: 1 },
        {
          message: `Nothing written: E${epic.number} is a draft, and a quest in a draft epic cannot be accepted. Leave out --accept; whether the epic is ready is its owner's call.`,
        },
      );
    }
  }

  /**
   * The records with GitHub's state beside them, for a project connected to
   * GitHub (#Q4367); as they were otherwise.
   */
  protected async withStates<T extends { url: string }>(
    projectId: number,
    records: T[],
  ): Promise<Array<T & { state?: string; checks?: string; review?: string }>> {
    if (records.length === 0) return records;
    const states = await this.pullRequestApi
      .getPullRequestStates({
        params: { projectId },
        body: { urls: records.slice(0, 50).map((pr) => pr.url) },
      })
      .then((answer) => answer.items)
      .catch(() => []);
    return records.map((pr) => {
      const state = states.find((it) => it.url === pr.url);
      return state
        ? {
            ...pr,
            state: state.state,
            checks: state.checks,
            review: state.review,
          }
        : pr;
    });
  }
}
