import { $inject, Alepha, z } from "alepha";
import { $analytics } from "alepha/api/analytics";
import { db } from "alepha/orm";

import { ActivityNames } from "../services/ActivityNames.ts";
import { machines } from "./machines.ts";

/**
 * Core's portable analytics datasets (#E75: `LoreAnalytics` split per module,
 * dataset names unchanged): the project activity rates, keyed by project,
 * and the MCP tool calls, keyed by tool. Deploy's datasets (views, vitals,
 * errors) are in `DeployAnalytics`. A machine's gauges over time are here
 * too (#Q5310): a monitored machine reports with Ship off.
 */
export class ProjectAnalytics {
  protected readonly alepha = $inject(Alepha);

  /**
   * Injected when a name is asked for, not with the class: it brings
   * repositories, and declaring a dataset forces no database on anyone.
   */
  protected get names(): ActivityNames {
    return this.alepha.inject(ActivityNames);
  }

  /**
   * How much happens in a project, by kind, over time (#E65).
   *
   * The counting half of the split decided on 2026-09-20: `$audit` keeps
   * `/project/activities`, which needs exact rows in exact time order with a
   * per-row payload, and this dataset takes the rates. A rollup folding a
   * day's identical events into one row carrying a count is a loss for a feed
   * and precisely the point for a bar, so the two questions stopped sharing
   * one table.
   *
   * What it replaces: Home's momentum bars used to read 13,428 `audits` rows
   * a load with an already optimal plan - a range seek per project over the
   * fourteen-day slice, plus a temp B-tree for a `GROUP BY` on a computed
   * `STRFTIME`. Fourteen days of activity simply IS 13,428 rows, so the cost
   * was the storage rather than the query. On Workers this dataset answers the
   * same question out of Analytics Engine and reads zero D1 rows.
   *
   * ## The dimensions, decided rather than defaulted
   *
   * `project` is the index: Analytics Engine samples equitably per index
   * value, and per-project is the granularity every read here filters on. It
   * carries the audit row's `scopeId`, which is the project id as text.
   *
   * ⚠️ **Only project-scoped audit rows are recorded at all.** The app layer
   * (a sign-in, a project created before there is a project to file it under,
   * a parameter change) is `scopeId IS NULL` in `audits`, and there is no
   * project it belongs to. Those rows are SKIPPED rather than landing under
   * `""` - see `LoreAuditService`. An empty-string project would be a real
   * value on every backend, would be summed into no chart, and would still
   * consume Analytics Engine's per-index sampling budget.
   *
   * `type` and `action` are the audit row's own two columns, which is what
   * makes a "what kind of work happens here" chart possible: `type` is the
   * resource kind, `action` the verb.
   *
   * `actor` is the user id, or `system` for a write with no token behind it.
   * Bounded by a project's membership, so it groups safely.
   *
   * `channel` is how the write arrived: `web`, `mcp`, `cli`, `api`,
   * `automation` or `system` (#Q3011, `ActivityChannel`). Over MCP the actor is
   * the API key's owner, so it is the only thing that tells an agent's work
   * from its owner's.
   *
   * ⚠️ A point written before it existed reads `unknown`: on the relational
   * backend through the column default, on Analytics Engine as an empty slot,
   * which a reader folds into `unknown`. Never into `web`: that would credit
   * every old agent write to a person.
   *
   * **No `resourceId`.** Unbounded cardinality, never grouped by, and
   * drilling from a bar into its events is what `/project/activities` is for.
   *
   * **No `area`, `epic` or `severity`.** None of the first two is on the audit
   * row, so recording either would mean a read per write on the hottest path
   * in the app. `severity` is on the row and free, and is still left out: it
   * is `info` on essentially every row here, because a failed write does not
   * usually reach the audit log at all. All three are cheap to ADD later - a
   * name goes on the end of the slot map and moves nothing - which is the
   * whole reason the list is allowed to start short.
   *
   * ## ⚠️ Append only, from the first commit
   *
   * Pinned like `errors` and `stats`, and for the reason `views` learned
   * twice: slots used to derive from alphabetically sorted names, so adding
   * `referrer` there cost eight days of history and adding `browser` would
   * have cost a month. A new dimension goes on the END of this list, whatever
   * it is called, and moves nothing. Reordering re-slots the whole dataset,
   * and Analytics Engine has no update or delete API to repair it with.
   *
   * `project` is a plain `z.text()` rather than a `db.ref` into `projects`,
   * which is where this dataset deliberately differs from the four above.
   * Those key on a `sigils` row whose deletion is a real operator
   * action the UI warns about; a Lore project is soft-deleted (`deletedAt`)
   * and its `audits` rows carry the same untyped `scopeId` with no foreign
   * key. A cascade here would erase a project's rates on a hard delete while
   * its audit rows survived, which is the two halves of one split disagreeing.
   */
  public readonly activity = $analytics({
    name: "project_activity",
    index: "project",
    dimensions: z.object({
      /**
       * The audit row's `scopeId`: the project id, as text. Text rather than
       * an integer because that is what `audits.scopeId` is, and a dimension
       * that disagrees with the column it is copied from is a join waiting to
       * be got wrong.
       */
      project: z.string(),
      /**
       * The resource kind - `quest`, `folio`, `epic`, `release`, `member` and
       * the rest of `LoreAudits`.
       */
      type: z.string(),
      /**
       * The verb - `create`, `update`, `complete`, `publish`, and so on.
       */
      action: z.string(),
      /**
       * Who did it, as a user id, or `system` when the write carried no
       * token. Defaulted for the same SQLite reason every dimension on
       * `views` carries one: on the relational backend a later addition is
       * `ALTER TABLE ... ADD x text NOT NULL`, which SQLite refuses outright
       * on a table that already holds rows.
       */
      actor: z.string().default("system"),
      /**
       * How the write arrived. Appended at the END of the slot map.
       */
      channel: z.string().default("unknown"),
    }),
    /**
     * One measure, and it is the audit row's `eventCount` rather than a bare
     * `1`.
     *
     * `$audit`'s `coalesce` folds a burst of identical writes into one row
     * carrying a count, so the relational query this replaces summed
     * `eventCount` for exactly that reason. Here every recorded event adds
     * one, because a point is written per `create()` CALL - including the
     * calls that merge into an existing row - so the sum matches
     * `SUM(event_count)` over the same window without the dataset having to
     * know what coalescing is.
     */
    measures: z.object({ count: z.number() }),
    slots: {
      dimensions: ["project", "type", "action", "actor", "channel"],
      measures: ["count"],
    },
    /**
     * Fourteen days is what Home draws, so 30d hot leaves a comfortable
     * margin of hour-precision rows; past that a day bucket is all any chart
     * here asks for. 400d cold matches the other four datasets.
     */
    retention: { hot: "30d", rollup: "day", cold: "400d" },
    view: {
      title: "Activity",
      unit: "events",
      order: 1,
      metrics: {
        events: { label: "Events", value: "count" },
        completed: {
          label: "Quests completed",
          value: {
            measure: "count",
            where: { type: "quest", action: "complete" },
          },
        },
        created: {
          label: "Quests created",
          value: {
            measure: "count",
            where: { type: "quest", action: "create" },
          },
        },
        folios: {
          label: "Folio changes",
          value: { measure: "count", where: { type: "folio" } },
        },
        deploys: {
          label: "Deploys",
          value: { measure: "count", where: { type: "app", action: "deploy" } },
        },
      },
      dimensions: {
        project: {
          label: "Project",
          resolve: (ids) => this.names.projects(ids),
        },
        actor: {
          label: "Person",
          values: { system: "Lore" },
          resolve: (ids) => this.names.people(ids),
        },
        type: {
          label: "Kind",
          values: {
            quest: "Quest",
            epic: "Epic",
            folio: "Folio",
            requirement: "Requirement",
            usecase: "Use case",
            persona: "Persona",
            feedback: "Feedback",
            app: "App",
            release: "Release",
            code: "Code",
            ci: "CI",
            project: "Project",
            machine: "Machine",
            account: "Account",
            github: "GitHub",
          },
        },
        action: {
          label: "Action",
          values: {
            create: "Create",
            update: "Update",
            delete: "Delete",
            accept: "Accept",
            complete: "Complete",
            comment: "Comment",
            attach: "Attach",
            verify: "Verify",
            deploy: "Deploy",
            status: "Change status",
            push: "Push",
            pull_request: "Link a pull request",
            attachment: "Attach a file",
            commit: "Link a commit",
          },
        },
        channel: {
          label: "Channel",
          values: {
            web: "Web",
            mcp: "MCP",
            cli: "CLI",
            api: "API",
            system: "Lore",
            unknown: "Unknown",
          },
        },
      },
      top: "project",
    },
  });

  /**
   * How often each MCP tool is called, and how those calls end (#E65).
   *
   * ## The one question in this app with no data behind it at all
   *
   * MCP is Lore's primary consumer, and a tool call leaves **no row in any
   * entity table**. A write does produce an audit row, so `quest_update` is
   * visible after the fact as `quest:update` - but a read does not, and reads
   * are most of the traffic: `quest_get`, `project_context`, `folio_get`,
   * `quest_list` pass through this app and vanish. "Which tools do agents
   * actually call" was therefore unanswerable, in every surface, by
   * construction. This dataset is what makes it a chart.
   *
   * It is also what this epic's premise rested on: the store is worth more
   * than a daily counts table only if a FAMILY of event-rate charts exists.
   * `project_activity` was one member and could have been a D1 table; this is
   * the second, and it could not have been, because nothing was ever stored.
   *
   * ## The dimensions
   *
   * `tool` is the index: Analytics Engine samples equitably per index value,
   * so a hot tool cannot starve a rare one out of the sample, and per-tool is
   * the granularity every read here groups by.
   *
   * `outcome` is `ok`, `refused`, `error` or `aborted`, which is what makes the chart
   * diagnostic rather than decorative. A tool that is called constantly and
   * refuses half those calls has a description or a schema that misleads, and
   * that is invisible in a total. `refused` is a status under 500 or an
   * `McpError` the caller cannot fix by retrying - the same split
   * `McpServerProvider` already makes when it decides whether to log at
   * `warn` or at `error`. `aborted` is a client that left before the tool
   * answered, which says nothing about the tool.
   *
   * `actor` is the calling user's id, or `anon`. Bounded by the instance's
   * accounts.
   *
   * `project` is the project the tool actually resolved through its permission
   * check, or `none` (#Q3012). It is never read from the arguments: a tool
   * names its project under a different key per tool and sometimes not at all
   * (`project_list`), so that would be a per-tool guess. `McpProjectScope` takes
   * it from `$ownsProject` and `ProjectTools.resolveProjectId`, which is what
   * lets a project see what agents did in it. A call refused before a check
   * passed is `none`, so a stranger's probing reads on no project's page.
   * ⚠️ A point written before it existed reads `none` on the relational
   * backend, and an empty slot on Analytics Engine: a reader folds that too.
   *
   * ## ⚠️ Append only, from the first commit
   *
   * Pinned like every dataset above. A new dimension goes on the END of the
   * list, whatever it is called. See `views` for what reordering cost twice.
   */
  public readonly mcpCalls = $analytics({
    name: "mcp_calls",
    index: "tool",
    dimensions: z.object({
      /**
       * The tool name as the MCP client asked for it - `quest_get`,
       * `project_context`. Unregistered names are recorded too, as
       * `unknown`: a client calling a tool that does not exist is exactly the
       * kind of thing worth seeing.
       */
      tool: z.string(),
      /**
       * `ok` | `refused` | `error` | `aborted`. Defaulted for the same SQLite reason
       * every dimension on `views` carries one.
       */
      outcome: z.string().default("ok"),
      /**
       * The calling user's id, or `anon` when the call carried no identity.
       */
      actor: z.string().default("anon"),
      /**
       * The project id the call resolved, as text, or `none`. Appended at the
       * END of the slot map.
       */
      project: z.string().default("none"),
    }),
    measures: z.object({ count: z.number() }),
    slots: {
      dimensions: ["tool", "outcome", "actor", "project"],
      measures: ["count"],
    },
    retention: { hot: "30d", rollup: "day", cold: "400d" },
    view: {
      title: "Agent calls",
      unit: "calls",
      order: 2,
      metrics: {
        calls: { label: "Calls", value: "count" },
        refused: {
          label: "Refused",
          value: { measure: "count", where: { outcome: "refused" } },
          per: "count",
          format: "percent",
          rank: "count",
        },
        failed: {
          label: "Failed",
          value: { measure: "count", where: { outcome: "error" } },
        },
      },
      dimensions: {
        tool: { label: "Tool" },
        project: {
          label: "Project",
          values: { none: "No project" },
          resolve: (ids) => this.names.projects(ids),
        },
        actor: {
          label: "Person",
          values: { anon: "Anonymous" },
          resolve: (ids) => this.names.people(ids),
        },
        outcome: {
          label: "Result",
          values: {
            ok: "Answered",
            refused: "Refused",
            error: "Failed",
            aborted: "Cut short",
          },
        },
      },
      top: "tool",
    },
  });
  /**
   * A machine's gauges over time (#Q5310, #Q5311): the series its Metrics tab
   * and the dashboard's `hostStats` tile draw. Replaces the hand-made
   * `machine_stats` and `machine_stat_hours`, as `host_stats` served the
   * legacy hosts before #Q4968.
   *
   * Two questions, two places: "CPU is 34% now" is the gauge on the
   * `machines` row (`gauges`, `gaugesAt`), upserted on every frame and never
   * read back from here; "CPU over 30 days" is this dataset.
   *
   * Each gauge folds `sum`, `min`, and `max`, paired with one sum-only sample
   * count per group so a mean is `sum / samples` on the way out
   * (`MachineGaugeSeries`), never a stored average of averages. A group is
   * recorded only from a frame carrying every gauge of it, and absent groups
   * are omitted (`null`, never `0`) so `min` and `avg` are never dragged
   * towards zero. See `MachineGaugeSeries.GROUPS`.
   *
   * Not series: `cpu.count`, `uptime.seconds` and the network counters
   * (`net.rx.bytes`, cumulative, whose mean means nothing). They are read
   * from the current reading only.
   *
   * `machineId` is the index and a `db.ref` into `machines` with
   * `onDelete: "cascade"`, like `host_stats`: on the relational backend a
   * deleted machine takes its series with it.
   *
   * ⚠️ Pinned from the first commit. A new measure goes on the END of the
   * slot list, whatever it is called, and moves nothing.
   */
  public readonly machineGauges = $analytics({
    name: "machine_gauges",
    index: "machineId",
    resolution: "1m",
    dimensions: z.object({
      machineId: db.ref(z.uuid(), () => machines.cols.id, {
        onDelete: "cascade",
      }),
    }),
    measures: z.object({
      cpu: z.number(),
      cpuSamples: z.number(),
      memory: z.number(),
      memoryUsed: z.number(),
      memoryTotal: z.number(),
      memorySamples: z.number(),
      disk: z.number(),
      diskUsed: z.number(),
      diskTotal: z.number(),
      diskSamples: z.number(),
      load1: z.number(),
      load5: z.number(),
      load15: z.number(),
      loadSamples: z.number(),
      swapUsed: z.number(),
      swapTotal: z.number(),
      swapSamples: z.number(),
    }),
    folds: {
      cpu: ["sum", "min", "max"],
      memory: ["sum", "min", "max"],
      memoryUsed: ["sum", "min", "max"],
      memoryTotal: ["sum", "min", "max"],
      disk: ["sum", "min", "max"],
      diskUsed: ["sum", "min", "max"],
      diskTotal: ["sum", "min", "max"],
      load1: ["sum", "min", "max"],
      load5: ["sum", "min", "max"],
      load15: ["sum", "min", "max"],
      swapUsed: ["sum", "min", "max"],
      swapTotal: ["sum", "min", "max"],
    },
    slots: {
      dimensions: ["machineId"],
      measures: [
        "cpu",
        "cpuSamples",
        "memory",
        "memoryUsed",
        "memoryTotal",
        "memorySamples",
        "disk",
        "diskUsed",
        "diskTotal",
        "diskSamples",
        "load1",
        "load5",
        "load15",
        "loadSamples",
        "swapUsed",
        "swapTotal",
        "swapSamples",
      ],
    },
    /**
     * Minutes for 48 hours (1h range), hours for 30 days (24h and 7d ranges),
     * and days for 400 days (30d range and hostStats history).
     */
    retention: [
      { resolution: "1m", keep: "48h" },
      { resolution: "1h", keep: "30d" },
      { resolution: "1d", keep: "400d" },
    ],
    view: {
      title: "Machines",
      unit: "CPU",
      order: 8,
      continuous: true,
      metrics: {
        cpu: {
          label: "CPU",
          value: "cpu",
          per: "cpuSamples",
          format: "percent",
          scale: 0.01,
          rank: "highest",
        },
        memory: {
          label: "Memory",
          value: "memory",
          per: "memorySamples",
          format: "percent",
          scale: 0.01,
          rank: "highest",
        },
        disk: {
          label: "Disk",
          value: "disk",
          per: "diskSamples",
          format: "percent",
          scale: 0.01,
          rank: "highest",
        },
      },
      dimensions: {
        machineId: {
          label: "Machine",
          resolve: (ids) => this.names.machines(ids),
          table: true,
        },
      },
      alert: {
        metric: "disk",
        by: "machineId",
        above: 0.9,
        over: "day",
        label: "over 90% disk",
      },
    },
  });
}
