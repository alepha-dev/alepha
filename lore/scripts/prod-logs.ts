import { execFileSync } from "node:child_process";

import { $inject, z } from "alepha";
import { $command, CommandError, UsageError } from "alepha/command";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";

/**
 * `prod-logs`: a deployed Lore's Worker logs, read from Workers Observability
 * through the `cf` CLI (signed in with `cf auth login`; nothing else to
 * install).
 *
 *   yarn alepha prod-logs --from 2026-12-14T15:36:40Z --to 2026-12-14T15:37:30Z
 *   yarn alepha prod-logs --since 15m --grep 01a27533
 *   yarn alepha prod-logs --since 2h --path /api/machines --errors
 *
 * The account is `CLOUDFLARE_ACCOUNT_ID`, else the one of the signed-in
 * accounts that holds the Worker. A full window is warned about: narrow it
 * rather than trust what is missing.
 *
 * What Lore's logs hold, and what they don't, is in lore/AGENTS.md
 * ("Production logs").
 */
export class ProdLogsCommand {
  protected readonly log = $logger();
  protected readonly dateTime = $inject(DateTimeProvider);

  public readonly prodLogs = $command({
    name: "prod-logs",
    description:
      "Read a deployed Lore's Worker logs from Workers Observability (cf auth login)",
    flags: z.object({
      worker: z
        .text()
        .describe("The Worker script (default lore-production)")
        .optional(),
      from: z
        .text()
        .describe("Start of the window, an ISO time (UTC)")
        .optional(),
      to: z.text().describe("End of the window, an ISO time (UTC)").optional(),
      since: z
        .text()
        .describe(
          "<n>m, <n>h or <n>d back from now, instead of --from (default 15m)",
        )
        .optional(),
      grep: z
        .text()
        .describe("Keep the events whose message, path or fields contain it")
        .optional(),
      path: z
        .text()
        .describe(
          "Keep the requests whose trigger (method and path) contains it",
        )
        .optional(),
      errors: z.boolean().describe("Only error and warn events").optional(),
      invocations: z
        .boolean()
        .describe(
          "One line per invocation (request, queue batch, socket message): type, outcome, wall and CPU time",
        )
        .optional(),
      json: z.boolean().describe("The raw events, for jq").optional(),
      limit: z
        .integer()
        .describe("Events per call (default 2000, the API's ceiling)")
        .optional(),
    }),
    handler: async ({ flags, print }) => {
      const worker = flags.worker ?? "lore-production";
      const limit = flags.limit ?? 2000;
      const to = flags.to ? Date.parse(flags.to) : this.dateTime.nowMillis();
      const from = flags.from
        ? Date.parse(flags.from)
        : this.since(flags.since ?? "15m");
      if (Number.isNaN(from) || Number.isNaN(to)) {
        throw new UsageError(
          "--from and --to take ISO times, e.g. 2026-12-14T15:36:40Z",
        );
      }

      const account = this.accountOf(worker);
      const filters = [
        {
          key: "$metadata.service",
          operation: "eq",
          type: "string",
          value: worker,
        },
        ...(flags.errors
          ? [
              {
                kind: "group",
                filterCombination: "or",
                filters: ["error", "warn", "ERROR", "WARN"].map((value) => ({
                  key: "$metadata.level",
                  operation: "eq",
                  type: "string",
                  value,
                })),
              },
            ]
          : []),
        ...(flags.path
          ? [
              {
                key: "$metadata.trigger",
                operation: "includes",
                type: "string",
                value: flags.path,
              },
            ]
          : []),
      ];

      const raw = this.cf(
        [
          "o11y",
          "telemetry",
          "query",
          "--query-id",
          "lore-prod-logs",
          "--timeframe-from",
          String(from),
          "--timeframe-to",
          String(to),
          "--view",
          "events",
          "--limit",
          String(limit),
          "--parameters-filters",
          JSON.stringify(filters),
        ],
        account,
      );
      const body = JSON.parse(raw) as {
        events?: { events?: WorkerEvent[] } | WorkerEvent[];
      };
      const all: WorkerEvent[] = Array.isArray(body.events)
        ? body.events
        : (body.events?.events ?? []);
      if (all.length >= limit) {
        this.log.warn(
          `${all.length} events: the window is full, some are missing. Narrow --from/--to or add --path/--grep.`,
        );
      }

      const needle = flags.grep?.toLowerCase();
      const events = all
        .filter(
          (e) => !needle || JSON.stringify(e).toLowerCase().includes(needle),
        )
        .sort((a, b) => a.timestamp - b.timestamp);

      if (flags.json) {
        print(JSON.stringify(events, null, 2));
      } else if (flags.invocations) {
        for (const line of this.invocations(events)) print(line);
      } else {
        for (const line of this.lines(events)) print(line);
      }
    },
  });

  protected since(value: string): number {
    const match = /^(\d+)([mhd])$/.exec(value);
    if (!match) {
      throw new UsageError(`--since takes <n>m, <n>h or <n>d, not ${value}`);
    }
    const unit = { m: 60_000, h: 3_600_000, d: 86_400_000 }[
      match[2] as "m" | "h" | "d"
    ];
    return this.dateTime.nowMillis() - Number(match[1]) * unit;
  }

  protected cf(args: string[], account?: string): string {
    try {
      return execFileSync("cf", args, {
        encoding: "utf8",
        maxBuffer: 256 * 1024 * 1024,
        env: account
          ? { ...process.env, CLOUDFLARE_ACCOUNT_ID: account }
          : process.env,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      const stderr = (error as { stderr?: string }).stderr ?? String(error);
      throw new CommandError(
        {},
        { message: `cf ${args.slice(0, 3).join(" ")} failed:\n${stderr}` },
      );
    }
  }

  protected accountOf(worker: string): string {
    if (process.env.CLOUDFLARE_ACCOUNT_ID) {
      return process.env.CLOUDFLARE_ACCOUNT_ID;
    }
    const who = JSON.parse(this.cf(["auth", "whoami"])) as {
      accounts?: { id: string }[];
    };
    for (const { id } of who.accounts ?? []) {
      const workers = JSON.parse(this.cf(["workers", "list"], id)) as {
        id?: string;
        name?: string;
      }[];
      if (workers.some((w) => (w.name ?? w.id) === worker)) {
        return id;
      }
    }
    throw new CommandError(
      {},
      {
        message: `No signed-in account holds the Worker ${worker}: set CLOUDFLARE_ACCOUNT_ID, or cf auth login`,
      },
    );
  }

  /**
   * One line per invocation: its event that carries the outcome (the others
   * of the same request are the app's own lines, startup included).
   */
  protected invocations(events: WorkerEvent[]): string[] {
    const byRequest = new Map<string, WorkerEvent>();
    for (const e of events) {
      const id = e.$metadata.requestId ?? String(e.timestamp);
      const kept = byRequest.get(id);
      if (!kept || (!kept.$workers?.outcome && e.$workers?.outcome)) {
        byRequest.set(id, e);
      }
    }
    return [...byRequest.values()]
      .sort((a, b) => a.timestamp - b.timestamp)
      .map((e) => {
        const w = e.$workers ?? {};
        const what = JSON.stringify(w.event ?? {}).slice(0, 160);
        return `${this.time(e.timestamp)} ${w.eventType ?? "?"} ${w.outcome ?? "?"} wall=${w.wallTimeMs ?? "?"}ms cpu=${w.cpuTimeMs ?? "?"}ms ${e.$metadata.trigger ?? ""} ${what}`;
      });
  }

  protected lines(events: WorkerEvent[]): string[] {
    return events.map((e) => {
      const m = e.$metadata;
      const {
        message: _m,
        level: _l,
        service: _s,
        app: _a,
        time: _t,
        ...rest
      } = e.source ?? {};
      const extra = Object.keys(rest).length
        ? ` ${JSON.stringify(rest).slice(0, 600)}`
        : "";
      return `${this.time(e.timestamp)} ${(m.level ?? "").padEnd(5)} ${m.trigger ?? e.$workers?.eventType ?? ""} | ${m.message ?? ""}${extra}`;
    });
  }

  protected time(ms: number): string {
    return new Date(ms).toISOString().slice(11, 23);
  }
}

type WorkerEvent = {
  timestamp: number;
  source?: Record<string, unknown> & { message?: string; level?: string };
  $metadata: {
    requestId?: string;
    level?: string;
    message?: string;
    trigger?: string;
    service?: string;
  };
  $workers?: {
    eventType?: string;
    outcome?: string;
    wallTimeMs?: number;
    cpuTimeMs?: number;
    event?: Record<string, unknown>;
  };
};
