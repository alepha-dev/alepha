import {
  HostJobService,
  HostJobs,
  type HostJobSummary,
  MemberFeed,
} from "@lore/core/api";
import { DURATION_PATTERN } from "@lore/core/machine";
import { HOST_JOB_CHANGED, machines } from "@lore/core/schemas";
import { $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $repository } from "alepha/orm";

import { type ChatSession, chatSessions } from "../entities/chatSessions.ts";
import type { AssistantKeptWork } from "../schemas/assistantSessionResourceSchema.ts";
import type { ChatKeptWork as Kept } from "../schemas/chatKeptWorkSchema.ts";

/**
 * What a session that writes has not pushed, and the day its host deletes it
 * (#Q6492).
 *
 * Bay says it once, in the warning a job ends with (`Workspaces.finishWrite`):
 * `kept <project>/<workspace>, 2 unpushed commit(s) and 3 uncommitted
 * change(s)`. It is written on the session then, since a session moved to
 * another host or agent starts under another id and would lose the way back.
 */
export class ChatKeptWork {
  protected static readonly MAX = 10;
  /**
   * How long a worktree left on another host is still said to be deleted.
   */
  protected static readonly GONE_MS = 7 * 86_400_000;
  protected static readonly UNITS: Record<string, number> = {
    ms: 1,
    s: 1000,
    m: 60_000,
    h: 3_600_000,
    d: 86_400_000,
  };

  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly feed = $inject(MemberFeed);
  protected readonly hostJobs = $inject(HostJobs);
  protected readonly hostJobService = $inject(HostJobService);
  protected readonly sessions = $repository(chatSessions);
  protected readonly machineRows = $repository(machines);

  /**
   * Whether a job's end says something of a session's worktree: it had one,
   * and the job got as far as working in it. One that ended before, stopped
   * in the queue or refused by its host, leaves what was kept as it was.
   */
  public static speaks(job: HostJobSummary): boolean {
    return (
      job.input.lane === "chat" &&
      job.input.source?.mode === "write" &&
      job.machineId !== undefined &&
      job.input.workspace !== undefined &&
      (job.commit !== undefined || ChatKeptWork.isKept(job.warning))
    );
  }

  protected static isKept(warning: string | undefined): boolean {
    return warning?.startsWith("kept ") ?? false;
  }

  /**
   * Writes on the session what the job left. Under the session's lock.
   */
  public async record(sessionId: string, job: HostJobSummary): Promise<void> {
    if (!ChatKeptWork.speaks(job)) return;
    const session = await this.sessions.findOne({
      where: { id: { eq: sessionId } },
    });
    if (!session) return;
    const hostId = job.machineId!;
    const workspace = job.input.workspace!;
    const others = (session.keptWork ?? []).filter(
      (it) => it.hostId !== hostId || it.workspace !== workspace,
    );
    // A lost job's worktree was never read: it stays, whatever it holds.
    const lost = job.reason?.startsWith(HostJobService.LOST_PREFIX) ?? false;
    const kept: Kept[] =
      lost || ChatKeptWork.isKept(job.warning)
        ? [
            ...others,
            {
              hostId,
              workspace,
              endedAt: job.endedAt ?? this.dateTime.nowISOString(),
              ...(lost
                ? { unread: true }
                : ChatKeptWork.countsOf(job.warning!)),
            },
          ].slice(-ChatKeptWork.MAX)
        : others;
    if (!kept.length && !session.keptWork?.length) return;
    await this.sessions.updateById(session.id, {
      keptWork: (kept.length ? kept : null) as never,
    });
    // The job ends minutes after the last answer, on a page that shows the
    // session: its own frame may have been read before this write.
    await this.feed.emit([session.userId], {
      kind: HOST_JOB_CHANGED,
      data: {
        projectId: job.projectId,
        machineId: hostId,
        jobId: job.id,
        status: job.status,
      },
    });
  }

  protected static countsOf(
    warning: string,
  ): Pick<Kept, "commits" | "changes"> {
    const commits = /(\d+) unpushed commit/.exec(warning)?.[1];
    const changes = /(\d+) uncommitted change/.exec(warning)?.[1];
    return {
      ...(commits ? { commits: Number(commits) } : {}),
      ...(changes ? { changes: Number(changes) } : {}),
    };
  }

  /**
   * What the session shows: nothing of its own worktree while a job runs in
   * it, since what is left is known when that job ends.
   */
  public async of(session: ChatSession): Promise<AssistantKeptWork[]> {
    if (!session.keptWork?.length) return [];
    const job = session.jobId
      ? await this.hostJobs.get(session.jobId)
      : undefined;
    const busy = job?.status === "running" || job?.status === "queued";
    const isHere = (it: Kept) =>
      it.hostId === session.hostId && it.workspace === session.workspace;
    const shown = session.keptWork.filter((it) => !busy || !isHere(it));
    if (!shown.length) return [];

    const hostIds = [...new Set(shown.map((it) => it.hostId))];
    const [hosts, ttls] = await Promise.all([
      this.machineRows.findMany({ where: { id: { inArray: hostIds } } }),
      Promise.all(
        hostIds.map(async (id) => {
          const runners = await this.hostJobService
            .runnersOf(id)
            .catch(() => undefined);
          return [id, ChatKeptWork.durationOf(runners?.workspaceTtl)] as const;
        }),
      ).then((it) => new Map(it)),
    ]);
    return shown.flatMap((it) => {
      const ttl = ttls.get(it.hostId);
      const host = hosts.find((row) => row.id === it.hostId);
      const deletesAt = ttl
        ? this.dateTime.of(it.endedAt).add(ttl, "millisecond")
        : undefined;
      if (
        !isHere(it) &&
        deletesAt
          ?.add(ChatKeptWork.GONE_MS, "millisecond")
          .isBefore(this.dateTime.now())
      ) {
        return [];
      }
      return [
        {
          state:
            ttl === 0
              ? "forever"
              : deletesAt?.isBefore(this.dateTime.now())
                ? "deleted"
                : "kept",
          here: isHere(it),
          ...(host ? { machine: host.label || host.slug } : {}),
          ...(it.commits === undefined ? {} : { commits: it.commits }),
          ...(it.changes === undefined ? {} : { changes: it.changes }),
          ...(it.unread ? { unread: true } : {}),
          ...(deletesAt ? { deletesAt: deletesAt.toISOString() } : {}),
        } satisfies AssistantKeptWork,
      ];
    });
  }

  /**
   * A setting Bay sends as it is written (`7d`), in milliseconds. Unknown
   * for a host that sent none.
   */
  protected static durationOf(value: string | undefined): number | undefined {
    const match = DURATION_PATTERN.exec(value?.trim() ?? "");
    return match
      ? Number(match[1]) * (ChatKeptWork.UNITS[match[2]!] ?? 0)
      : undefined;
  }
}
