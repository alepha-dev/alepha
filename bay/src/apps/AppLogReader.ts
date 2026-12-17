import { $inject, AlephaError } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { RE2JS } from "re2js";

import { ControlRefusal } from "../errors/BayErrors.ts";
import { type AppRecord, AppStore } from "./AppStore.ts";
import { AppSupervisor } from "./AppSupervisor.ts";
import type { LogLine } from "./DockerClient.ts";

/** A replica's line, merged by time: `[#2] ...` once the app runs more than one. */
export interface ReplicaLogLine extends LogLine {
  replica?: number;
}

/**
 * What a `logs` command keeps of the tail (#Q5227): the lines matching
 * `grep`, and those of the last `sinceSeconds`. A line Docker gave no time
 * is kept by `sinceSeconds`.
 */
export interface LogFilter {
  /**
   * RE2 (`re2js`), as the Go Bay ran it: linear in the line, so a pattern
   * any project member sends cannot stall this process, its proxy included,
   * the way a backtracking `RegExp` can.
   */
  grep?: { test(text: string): boolean };
  sinceSeconds?: number;
}

/**
 * Reads, filters (RE2 grep + sinceSeconds), merges across replicas in
 * timestamp order, and bounds app container logs for Lore and the CLI.
 */
export class AppLogReader {
  /** The longest line a `logs` answer carries, cut with `…`. */
  public static readonly MAX_LOG_LINE = 2000;
  /** The largest `logs` answer: what Lore's result route reads (1 MiB). */
  public static readonly MAX_LOGS_ANSWER_BYTES = 1024 * 1024;

  protected readonly supervisor = $inject(AppSupervisor);
  protected readonly dateTime = $inject(DateTimeProvider);

  /** Docker's RFC 3339 prefix (`timestamps=1`) split off a line. */
  public static splitTimestamp(text: string): { at: string; text: string } {
    const space = text.indexOf(" ");
    if (space > 0 && /^\d{4}-\d{2}-\d{2}T/.test(text))
      return { at: text.slice(0, space), text: text.slice(space + 1) };
    return { at: "", text };
  }

  /** A `logs` command's pattern, compiled as RE2, or why it does not compile. */
  public static compileLogGrep(pattern: string): {
    test(text: string): boolean;
  } {
    try {
      return RE2JS.compile(pattern);
    } catch (error) {
      throw new AlephaError(
        `the grep pattern does not compile: ${(error as Error).message}`,
      );
    }
  }

  /** The filter as a predicate over a line's time and text. */
  public static logPredicate(
    filter: LogFilter,
    nowMs: number,
  ): (at: string, text: string) => boolean {
    const since = filter.sinceSeconds
      ? nowMs - filter.sinceSeconds * 1000
      : undefined;
    return (at, text) => {
      if (filter.grep && !filter.grep.test(text)) return false;
      if (since !== undefined && at) {
        const ms = Date.parse(at.replace(/(\.\d{3})\d+/, "$1"));
        if (!Number.isNaN(ms) && ms < since) return false;
      }
      return true;
    };
  }

  /**
   * A `logs` answer that fits (#Q5227): each line cut at {@link MAX_LOG_LINE}
   * characters, ending in `…`, and the OLDEST lines dropped until the answer
   * is at most `maxBytes` as JSON, counted in `truncated`.
   */
  public static fitLogsAnswer(
    lines: LogLine[],
    maxBytes = AppLogReader.MAX_LOGS_ANSWER_BYTES,
  ): {
    status: "done";
    logs: Array<{ stream: LogLine["stream"]; text: string }>;
    truncated?: number;
  } {
    const logs = lines.map((l) => ({
      stream: l.stream,
      text:
        l.text.length > AppLogReader.MAX_LOG_LINE
          ? `${l.text.slice(0, AppLogReader.MAX_LOG_LINE - 1)}…`
          : l.text,
    }));
    const size = (it: unknown) =>
      new TextEncoder().encode(JSON.stringify(it)).length;
    let budget =
      maxBytes - size({ status: "done", logs: [], truncated: 0 }) - 16;
    let first = logs.length;
    while (first > 0) {
      const cost = size(logs[first - 1]) + 1;
      if (cost > budget) break;
      budget -= cost;
      first--;
    }
    const dropped = first;
    return {
      status: "done",
      logs: logs.slice(dropped),
      ...(dropped > 0 ? { truncated: dropped } : {}),
    };
  }

  /**
   * Each replica's lines merged in time order, prefixed `[#idx]` when more
   * than one replica speaks, the last `lines` of them, and of those only what
   * `keep` keeps.
   */
  public static mergeReplicaLogs(
    perReplica: Array<{ index: number; lines: LogLine[] }>,
    lines: number,
    keep: (at: string, text: string) => boolean = () => true,
  ): ReplicaLogLine[] {
    const prefixed = perReplica.length > 1;
    const all = perReplica.flatMap(({ index, lines: list }) =>
      list.flatMap((line, order) => {
        const { at, text } = AppLogReader.splitTimestamp(line.text);
        if (!keep(at, text)) return [];
        return {
          at,
          order,
          index,
          line: {
            stream: line.stream,
            text: prefixed ? `[#${index}] ${text}` : text,
            replica: index,
          },
        };
      }),
    );
    all.sort((a, b) =>
      a.at === b.at
        ? a.index === b.index
          ? a.order - b.order
          : a.index - b.index
        : a.at < b.at
          ? -1
          : 1,
    );
    return all.slice(-lines).map((x) => x.line);
  }

  /**
   * The tail of an app's output across its replicas, merged in time order.
   */
  public async read(
    app: AppRecord,
    lines = 200,
    replica: number | "all" = "all",
    filter: LogFilter = {},
  ): Promise<ReplicaLogLine[]> {
    if (app.static) return [];
    const key = AppStore.appKey(app.name, app.env);
    const replicas = (app.replicas ?? []).filter(
      (r) => replica === "all" || r.index === replica,
    );
    if (replica !== "all" && !replicas.length)
      throw new ControlRefusal(
        { status: 404 },
        {
          message: `${key} has no replica #${replica} (it runs ${app.replicas?.length ?? 0})`,
        },
      );
    const per = await Promise.all(
      replicas.map(async (r) => ({
        index: r.index,
        lines: await this.supervisor.docker.logs(r.container, lines, true),
      })),
    );
    const merged = AppLogReader.mergeReplicaLogs(
      per,
      lines,
      AppLogReader.logPredicate(filter, this.dateTime.nowMillis()),
    );
    if (replica !== "all" && (app.replicas?.length ?? 0) > 1)
      for (const line of merged) line.text = `[#${replica}] ${line.text}`;
    return merged;
  }
}
