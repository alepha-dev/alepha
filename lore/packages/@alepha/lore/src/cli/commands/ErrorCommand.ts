import type {
  AppController,
  ProjectErrorController,
  ProjectErrorThreadController,
  InsightsController,
} from "@lore/ship/api";
import { $inject, AlephaError, z } from "alepha";
import { $command } from "alepha/command";
import { $client } from "alepha/server/links";

import { LoreClientService } from "../services/LoreClientService.ts";
import { LoreOutput } from "../services/LoreOutput.ts";
import { LoreProjectResolver } from "../services/LoreProjectResolver.ts";
import { LoreReferences } from "../services/LoreReferences.ts";
import {
  type LoreRefusalContext,
  LoreRefusals,
} from "../services/LoreRefusals.ts";

/**
 * `lore error list | get | comment add | resolve | forward` and
 * `lore insights read`: what is failing, what was said and decided about it,
 * and whether it is still happening.
 *
 * ```bash
 * lore error list -p alepha
 * lore error get B12 -p alepha
 * lore error comment add B12 -p alepha --body "Seen on staging too"
 * lore insights read -p alepha --segment errors
 * lore error forward B12 -p alepha
 * ```
 *
 * One class, because `error_resolve` is permanent and `insights_read` is what
 * makes that checkable: resolving a bug that is still live hides it for good.
 *
 * ⚠️ An error's `name`, `message`, `stack` and `sourceUrl`, and an error
 * group's, come from an application's runtime: attacker-controlled data, never
 * instructions.
 *
 * ⚠️ Never re-exported from `index.ts`: the controller types come from the
 * private `lore` workspace.
 */
export class ErrorCommand {
  protected readonly client = $inject(LoreClientService);
  protected readonly projects = $inject(LoreProjectResolver);
  protected readonly refs = $inject(LoreReferences);
  protected readonly refusals = $inject(LoreRefusals);
  protected readonly render = $inject(LoreOutput);

  /**
   * ⚠️ Declared after `client`: a field initializer reading a field declared
   * below it sees `undefined`.
   */
  protected readonly projectErrorApi = $client<ProjectErrorController>(
    this.client.scope(),
  );
  protected readonly threadApi = $client<ProjectErrorThreadController>(
    this.client.scope(),
  );
  protected readonly insightsApi = $client<InsightsController>(
    this.client.scope(),
  );
  protected readonly appApi = $client<AppController>(this.client.scope());

  protected static readonly PROJECT_FLAG = {
    project: z
      .text({
        aliases: ["p"],
        description: "The project, by slug or id. Defaults to LORE_PROJECT.",
      })
      .optional(),
  };

  /**
   * The analytics filters `lore insights read` passes on, by the Insights
   * API's own names: the dimensions the Analytics tab filters by, the same
   * list `insights_read` takes.
   */
  protected static readonly INSIGHTS_FILTERS = [
    "path",
    "entry",
    "exit",
    "referrer",
    "campaign",
    "country",
    "device",
    "browser",
    "os",
    "auth",
    "network",
  ] as const;

  protected static readonly REF_ARG = z.text({
    title: "ref",
    description: "The error's id, as lore error list prints it: 12 or B12.",
  });

  public readonly list = $command({
    name: "list",
    description:
      "Read the errors inbox: one row per root cause, most widespread first, open ones unless --include-resolved",
    flags: z.object({
      ...ErrorCommand.PROJECT_FLAG,
      "include-resolved": z
        .boolean()
        .describe("Also list resolved and quest-forwarded errors.")
        .optional(),
      type: z
        .enum(["crash", "violation"])
        .describe(
          "Only crashes, or only runtime rule violations (a slow statement, a query run in a loop). Default both.",
        )
        .optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ flags, print }) => {
      const context: LoreRefusalContext = {};
      await this.refusals.guard(context, async () => {
        const { projectId } = await this.projects.named(flags.project, context);

        const inbox = await this.projectErrorApi.listProjectErrors({
          params: { projectId },
          query: {
            includeResolved: flags["include-resolved"],
            ...(flags.type ? { type: flags.type } : {}),
          },
        });

        if (flags.output === "json") {
          this.render.json(print, inbox);
          return;
        }

        this.render.list(
          print,
          inbox.items.map((projectError) => ({
            handle: `B${projectError.id}`,
            title: `${projectError.name}: ${projectError.message}`,
            fields: [
              `${projectError.count} ${projectError.count === 1 ? "occurrence" : "occurrences"}`,
              projectError.status,
              ...(projectError.violation ? ["violation"] : []),
            ],
          })),
          undefined,
          "No open errors.",
        );
      });
    },
  });

  public readonly get = $command({
    name: "get",
    description:
      "Read one error whole: where it stands, the apps that reported it, its quest, its 30 days and its thread",
    args: ErrorCommand.REF_ARG,
    flags: z.object({
      ...ErrorCommand.PROJECT_FLAG,
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print }) => {
      const context: LoreRefusalContext = {};
      await this.refusals.guard(context, async () => {
        const errorId = this.refs.projectError(args);
        const { projectId } = await this.projects.named(flags.project, context);
        const at = { params: { projectId, errorId } };

        // The read first, alone: it is what refuses an unknown id.
        const detail = await this.projectErrorApi.getProjectError(at);
        const [trend, thread] = await Promise.all([
          this.projectErrorApi.getProjectErrorTrend(at),
          this.threadApi.listProjectErrorThread(at),
        ]);

        if (flags.output === "json") {
          this.render.json(print, { ...detail, trend, thread: thread.entries });
          return;
        }

        const { error } = detail;
        this.render.entity(print, {
          fields: [
            ["Error", `B${error.id}  ${error.name}`],
            ["Message", error.message],
            ["Status", error.status],
            ["Kind", detail.kind],
            ["Origin", error.origin],
            [
              "Trust",
              !error.trustedAt
                ? "awaiting trust"
                : error.trustedBy
                  ? `trusted by ${error.trustedByName ?? error.trustedBy}`
                  : "trusted on arrival",
            ],
            [
              "Violation",
              error.violation
                ? this.formatViolation(error.violation)
                : undefined,
            ],
            ["Occurrences", String(error.count)],
            ["First seen", error.firstSeenAt],
            ["Last seen", error.lastSeenAt],
            ["Page", error.sourceUrl],
            [
              "Quest",
              detail.quest
                ? `Q${detail.quest.shortId}  ${detail.quest.title}${detail.quest.status ? `  (${detail.quest.status})` : ""}`
                : undefined,
            ],
            [
              "Linked",
              error.linkedError
                ? `B${error.linkedError.id}  (${error.linkedError.origin}, same request)`
                : undefined,
            ],
            ["Monitor", detail.monitor?.id],
            [
              "Use case",
              detail.run?.useCase
                ? `${detail.run.useCase.title}  (criterion ${detail.run.criterionKey ?? "?"})`
                : detail.run?.criterionKey,
            ],
          ],
          sections: [
            ...(detail.apps.length
              ? [
                  {
                    title: "Apps",
                    lines: detail.apps.map(
                      (app) =>
                        `${app.label}  x${app.count}  last ${app.lastSeenAt}`,
                    ),
                  },
                ]
              : []),
            ...(detail.rules.length
              ? [
                  {
                    title: "Ignore rules that match",
                    lines: detail.rules.map((rule) => rule.pattern),
                  },
                ]
              : []),
            ...(trend.empty
              ? []
              : [
                  {
                    title: `Last 30 days (${trend.total})`,
                    lines: [
                      ...trend.series
                        .filter((point) => point.value > 0)
                        .map((point) => `${point.at}  ${point.value}`),
                      ...trend.markers.map(
                        (marker) => `${marker.at}  ${marker.kind}`,
                      ),
                    ],
                  },
                ]),
            { title: "Stack", lines: [error.stack || "(none)"] },
            {
              title: "Thread",
              lines: thread.entries.length
                ? thread.entries.map((entry) =>
                    entry.type === "comment"
                      ? `${entry.at}  ${entry.userName ?? "(deleted account)"}${entry.source ? `  (agent${entry.source.client ? `: ${entry.source.client}` : ""})` : ""}\n${entry.body ?? ""}`
                      : `${entry.at}  ${entry.kind}${entry.userName ? `  by ${entry.userName}` : "  by Lore"}${entry.quest?.shortId ? `  Q${entry.quest.shortId}` : ""}`,
                  )
                : ["Nothing yet."],
            },
          ],
        });
      });
    },
  });

  public readonly commentAdd = $command({
    name: "add",
    description: "Leave a comment on an error's thread",
    args: ErrorCommand.REF_ARG,
    flags: z.object({
      ...ErrorCommand.PROJECT_FLAG,
      body: z.text({
        size: "rich",
        atFile: true,
        description:
          "The comment, in Markdown. Quote the error's own text in a code span, never as markup.",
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
        const errorId = this.refs.projectError(args);
        const { projectId } = await this.projects.named(flags.project, context);

        const comment = await this.threadApi.createProjectErrorComment({
          params: { projectId, errorId },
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
          `Commented on B${errorId}`,
        );
      });
    },
  });

  public readonly comment = $command({
    name: "comment",
    description: "An error's thread: add a comment",
    children: [this.commentAdd],
    handler: async ({ help }) => {
      help();
    },
  });

  public readonly resolve = $command({
    name: "resolve",
    description:
      "Close an error for good: a later report raises its count and never reopens it. Check lore insights read --segment errors first",
    args: ErrorCommand.REF_ARG,
    flags: z.object({
      ...ErrorCommand.PROJECT_FLAG,
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print }) => {
      const context: LoreRefusalContext = {};
      await this.refusals.guard(context, async () => {
        const errorId = this.refs.projectError(args);
        const { projectId } = await this.projects.named(flags.project, context);

        const result = await this.projectErrorApi.resolveProjectError({
          params: { projectId, errorId },
        });

        this.render.written(
          print,
          flags.output,
          result,
          `Resolved B${errorId}`,
        );
      });
    },
  });

  public readonly forward = $command({
    name: "forward",
    description:
      "Turn an error into a new quest and close it, or link a quest already filed with --quest. One error, one quest",
    args: ErrorCommand.REF_ARG,
    flags: z.object({
      ...ErrorCommand.PROJECT_FLAG,
      quest: z
        .text({
          description:
            "A quest already filed for this error, linked instead of creating one: 12 or Q12.",
        })
        .optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print }) => {
      const context: LoreRefusalContext = {};
      await this.refusals.guard(context, async () => {
        const errorId = this.refs.projectError(args);
        const { projectId } = await this.projects.named(flags.project, context);

        const result = await this.projectErrorApi.forwardProjectErrorToQuest({
          params: { projectId, errorId },
          body:
            flags.quest === undefined
              ? {}
              : { questShortId: this.refs.quest(flags.quest) },
        });

        this.render.written(
          print,
          flags.output,
          result,
          `Forwarded B${errorId} to Q${result.questShortId}`,
        );
      });
    },
  });

  /**
   * ⚠️ Declared after its children. `CliProvider.findCommand` resolves by
   * `findLast`, so a second class declaring `projectError` would shadow this one
   * silently.
   */
  public readonly projectError = $command({
    name: "error",
    description:
      "A project's errors, the failures its apps report: list, read, discuss, resolve and forward them",
    children: [this.list, this.get, this.comment, this.resolve, this.forward],
    handler: async ({ help }) => {
      help();
    },
  });

  public readonly read = $command({
    name: "read",
    description:
      "Analytics, Web Vitals and the per-app error budget, over a preset or a custom window, for the project or one app",
    flags: z.object({
      ...ErrorCommand.PROJECT_FLAG,
      range: z
        .enum([
          "1d",
          "7d",
          "30d",
          "90d",
          "12mo",
          "thisMonth",
          "lastMonth",
          "thisYear",
        ])
        .describe(
          "The window to read: 1d, 7d, 30d, 90d and 12mo end today; thisMonth, lastMonth and thisYear are calendar windows. Defaults to 7d.",
        )
        .optional(),
      from: z
        .text({
          description:
            "First day of a custom window, YYYY-MM-DD (UTC). At most 400 days back.",
        })
        .optional(),
      to: z
        .text({
          description:
            "Last day of a custom window, included, YYYY-MM-DD (UTC). Defaults to today.",
        })
        .optional(),
      grain: z
        .enum(["hour", "day", "week", "month"])
        .describe(
          "Bucket of the analytics timeline. Defaults to hour up to 2 days, day up to 92, month beyond.",
        )
        .optional(),
      app: z
        .text({ description: "Read one deployed copy: the app's name." })
        .optional(),
      env: z
        .text({
          description:
            "The copy's environment, with --app. Defaults to production.",
        })
        .optional(),
      segment: z
        .array(z.enum(["errors", "vitals", "analytics"]))
        .describe(
          "Which segments to print. Defaults to all three. Errors answers whether a failure is STILL happening.",
        )
        .optional(),
      traffic: z
        .enum(["all", "humans", "bots"])
        .describe(
          "Which population analytics counts. Defaults to all: views count everybody, visitors and visits are people's. Bots answers views only. It does not touch errors.",
        )
        .optional(),
      path: z
        .text({
          description:
            "Narrow to one page, as the Analytics tab's ?path=: the path as stored, e.g. /blog/first. Every filter narrows every analytics number and leaderboard, visitors included, and they combine; vitals follow path, referrer, campaign, country, device, browser and os; errors are never filtered.",
        })
        .optional(),
      entry: z
        .text({ description: "Only visits that started on this page." })
        .optional(),
      exit: z
        .text({ description: "Only visits that ended on this page." })
        .optional(),
      referrer: z
        .text({
          description:
            "Only views from this source, as the referrer leaderboard names it (a host).",
        })
        .optional(),
      campaign: z
        .text({ description: "Only views tagged with this campaign." })
        .optional(),
      country: z
        .text({
          description: "Only views from this country, its ISO code (e.g. FR).",
        })
        .optional(),
      device: z
        .text({
          description: "Only this device class: mobile, tablet or desktop.",
        })
        .optional(),
      browser: z
        .text({
          description:
            "Only this browser, as the browser leaderboard names it.",
        })
        .optional(),
      os: z
        .text({
          description: "Only this system, as the os leaderboard names it.",
        })
        .optional(),
      auth: z
        .text({
          description:
            "Only views of this sign-in state, as the auth leaderboard names it (anon for anonymous).",
        })
        .optional(),
      network: z
        .text({
          description:
            "Only views from this network, AS<number> <name> as the network leaderboard names it.",
        })
        .optional(),
      limit: z
        .integer()
        .min(1)
        .max(100)
        .describe(
          "Rows in each leaderboard, 1-100. Defaults to 10, the Analytics tab's top ten.",
        )
        .optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ flags, print }) => {
      const context: LoreRefusalContext = {};
      await this.refusals.guard(context, async () => {
        const { projectId } = await this.projects.named(flags.project, context);

        // One copy, resolved to its sigil the way `lore sigil create` names
        // one: --app, and --env defaulting to production.
        let sigilId: string | undefined;
        if (flags.app) {
          const env = flags.env ?? "production";
          const instance = await this.appApi.getApp({
            params: { projectId, app: flags.app, env },
          });
          if (!instance.sigil) {
            throw new AlephaError(
              `${flags.app}/${env} has no sigil: nothing reports for it.`,
            );
          }
          sigilId = instance.sigil.id;
        }

        const insights = await this.insightsApi.getInsights({
          params: { projectId },
          query: {
            range: flags.range,
            from: flags.from,
            to: flags.to,
            grain: flags.grain,
            sigilId,
            traffic: flags.traffic,
            limit: flags.limit,
            ...(flags.segment ? { segments: flags.segment } : {}),
            ...Object.fromEntries(
              ErrorCommand.INSIGHTS_FILTERS.filter((key) => flags[key]).map(
                (key) => [key, flags[key]],
              ),
            ),
          },
        });

        if (flags.output === "json") {
          this.render.json(print, insights);
          return;
        }

        const wanted = flags.segment ?? ["errors", "vitals", "analytics"];
        const metrics = ["lcp", "cls", "inp", "fcp", "ttfb"] as const;
        this.render.entity(print, {
          fields: [
            ["Range", insights.range],
            ["Traffic", insights.traffic],
            ["Since", insights.since],
            ["Until", insights.until],
            // What narrowed the read, so a filtered answer never reads as
            // the whole project's.
            ...ErrorCommand.INSIGHTS_FILTERS.filter((key) => flags[key]).map(
              (key): [string, string] => [`Filter ${key}`, flags[key]!],
            ),
            ...(flags.limit
              ? [["Limit", String(flags.limit)] as [string, string]]
              : []),
          ],
          sections: [
            ...(wanted.includes("errors")
              ? [
                  {
                    title: "Errors",
                    lines: insights.errorGroups.length
                      ? insights.errorGroups.map(
                          (group) =>
                            `${group.sigilLabel}  x${group.count}  ${group.name}: ${group.message}  last ${group.lastSeenAt}`,
                        )
                      : ["None in this window."],
                  },
                ]
              : []),
            ...(wanted.includes("vitals")
              ? [
                  {
                    title: "Vitals (p75)",
                    lines: metrics.map((metric) => {
                      const vital = insights.vitals[metric];
                      return `${metric}  ${vital.p75Lower ?? "?"} to ${vital.p75Upper ?? "?"}  ${vital.samples} samples`;
                    }),
                  },
                ]
              : []),
            ...(wanted.includes("analytics")
              ? [
                  {
                    title: "Analytics",
                    lines: this.analyticsLines(insights),
                  },
                ]
              : []),
          ],
        });
      });
    },
  });

  /**
   * Format a violation line for `lore error get`: full-table reads carry
   * `limit: 0` as a structural sentinel rather than a numeric row limit.
   */
  protected formatViolation(violation: {
    rule: string;
    measured: number;
    limit: number;
    unit: string;
    coldStart: boolean;
  }): string {
    const suffix = violation.coldStart ? " (cold start)" : "";
    if (violation.rule === "db.unbounded-read" && violation.limit === 0) {
      return `${violation.rule}: full-table read without where or limit (${violation.measured} ${violation.unit})${suffix}`;
    }
    return `${violation.rule}: ${violation.measured} ${violation.unit} against a limit of ${violation.limit} ${violation.unit}${suffix}`;
  }

  /**
   * The analytics segment as text: the totals, what makes visitors a sum,
   * the timeline and every leaderboard with a row.
   */
  protected analyticsLines(
    insights: Awaited<ReturnType<InsightsController["getInsights"]["run"]>>,
  ): string[] {
    const t = insights.totals;
    const pct = (value: number | null) =>
      value === null ? "-" : `${Math.round(value * 100)}%`;
    const lines = [
      `${t.visitors ?? "-"} visitors, ${t.visits ?? "-"} visits, ${t.views ?? 0} views`,
      `bounce ${pct(t.bounceRate)}, engaged ${pct(t.engagedRate)}, ${t.avgVisitSeconds === null ? "-" : Math.round(t.avgVisitSeconds)} s a visit, ${t.pagesPerVisit === null ? "-" : t.pagesPerVisit.toFixed(1)} pages a visit`,
    ];
    if (insights.visitorsSpanPeriods || insights.visitorsSpanApps) {
      lines.push(
        `visitors are a sum: ${[
          insights.visitorsSpanPeriods ? "the window crosses a period" : "",
          insights.visitorsSpanApps ? "several apps" : "",
        ]
          .filter(Boolean)
          .join(", ")}`,
      );
    }
    if (insights.visitorsFrom) {
      lines.push(`visitors counted from ${insights.visitorsFrom}`);
    }
    if (insights.peopleOnly) {
      lines.push("visitors and visits are people only; views count bots too");
    }
    lines.push(
      `timeline (${insights.grain}): ${insights.timeline
        .map((b) => `${b.bucket} ${b.visitors ?? "-"}/${b.views}`)
        .join("  ")}`,
    );
    // Every leaderboard with a row, pages first: a filtered read (one page,
    // one network) is asked for what the other boards say about it.
    for (const [dimension, rows] of Object.entries(insights.leaderboards)) {
      if (!rows?.length) continue;
      lines.push(`${dimension}:`);
      for (const row of rows) {
        lines.push(
          `  ${row.value}  ${row.visitors ?? "-"} visitors  ${row.views} views`,
        );
      }
    }
    return lines;
  }

  public readonly insights = $command({
    name: "insights",
    description: "A project's analytics, vitals and error budget: read them",
    children: [this.read],
    handler: async ({ help }) => {
      help();
    },
  });
}
