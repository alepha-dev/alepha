import type { HostJobController } from "@lore/core/api";
import {
  canInProject,
  currentProjectAtom,
  hasCapability,
  type JobChildCardContext,
  type JobChildCardRenderer,
} from "@lore/core/web";
import {
  useAction,
  useClient,
  useQuery,
  useQueryClient,
  useStore,
} from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { GitBranch } from "lucide-react";
import { useMemo } from "react";

import type { CodeBrowserController } from "../../../../../../api/controllers/CodeBrowserController.ts";
import { JobCommitBranches } from "./JobCommitBranches.ts";
import JobCommitCard from "./JobCommitCard.tsx";
import { JobCommitTracker } from "./JobCommitTracker.ts";

/**
 * `JobChildCardRegistry` entry of the Commit and branch card (#E245,
 * #Q5770), from `@lore/build` because it reads the code and the pull
 * requests: one card per pushed branch at its last push, its files and
 * lines read from the repository by the pushed commits' shas, and a
 * Pushed → Verify → Landed tracker read from the job's pull request. It
 * polls only while that pull request can still move.
 */
export const useJobCommitCards = (
  context: JobChildCardContext,
): JobChildCardRenderer => {
  const { tr } = useI18n();
  const [project] = useStore(currentProjectAtom);
  const codeApi = useClient<CodeBrowserController>();
  const jobApi = useClient<HostJobController>();
  const queryClient = useQueryClient();
  const canReadCode =
    Boolean(project) &&
    project!.id === context.projectId &&
    hasCapability(project!, "build") &&
    canInProject(project!, "code:read");

  const grouped = useMemo(
    () => JobCommitBranches.group(context.toolSteps, context.branch),
    [context.toolSteps, context.branch],
  );
  const hasBranches = canReadCode && grouped.branches.size > 0;

  // The job's pull requests: the same read as the session's inspector, so
  // a `job.changed` frame refreshes both.
  const jobKey = ["job-session-host-job", context.hostJobId];
  const job = useQuery(
    {
      key: jobKey,
      enabled: hasBranches && Boolean(context.hostJobId),
      handler: () => jobApi.getJob({ params: { jobId: context.hostJobId } }),
    },
    [hasBranches, context.hostJobId],
  );
  const prs = job.data?.pullRequests;

  // Files and lines of the pushed commits, per branch with known shas.
  const ranges = [...grouped.branches.values()]
    .map((branch) => {
      const shas = branch.commits
        .map((commit) => commit.sha)
        .filter((sha): sha is string => Boolean(sha));
      return shas.length
        ? {
            branch: branch.branch,
            first: shas[0]!,
            last: shas[shas.length - 1]!,
          }
        : undefined;
    })
    .filter((it) => it !== undefined);
  const rangesKey = ranges.map((it) => `${it.first}..${it.last}`).join(",");
  const stats = useQuery(
    {
      key: ["job-commit-stats", context.projectId, rangesKey],
      enabled: canReadCode && ranges.length > 0,
      handler: async () => {
        const out: Record<
          string,
          {
            files: number;
            additions: number;
            deletions: number;
            from?: string;
          }
        > = {};
        for (const range of ranges) {
          try {
            const first = await codeApi.getCodeCommit({
              params: { projectId: context.projectId, sha: range.first },
            });
            const diff = await codeApi.getCodeDiff({
              params: { projectId: context.projectId },
              query: {
                ...(first.parents[0] ? { from: first.parents[0] } : {}),
                to: range.last,
              },
            });
            out[range.branch] = {
              ...(first.parents[0] ? { from: first.parents[0] } : {}),
              files: diff.total,
              additions: diff.files.reduce(
                (sum, file) => sum + (file.additions ?? 0),
                0,
              ),
              deletions: diff.files.reduce(
                (sum, file) => sum + (file.deletions ?? 0),
                0,
              ),
            };
          } catch {
            // The repository does not know these commits (not pushed to
            // Lore Git, or a forge that does not answer): SHA and message.
          }
        }
        return out;
      },
      onError: () => {
        // Stats are a nicety: the card keeps its SHA and message.
      },
    },
    [canReadCode, context.projectId, rangesKey],
  );

  const tracks = new Map(
    [...grouped.branches.values()].map((branch) => {
      const pr = JobCommitTracker.prOf(prs, branch.branch);
      return [branch.branch, { pr, track: JobCommitTracker.of(pr) }] as const;
    }),
  );
  const pollSeconds = hasBranches
    ? Math.min(
        ...[...tracks.values()]
          .filter((it) => it.track.moving)
          .map((it) => it.track.pollSeconds ?? 60),
        Number.POSITIVE_INFINITY,
      )
    : Number.POSITIVE_INFINITY;
  const moving = Number.isFinite(pollSeconds);

  useAction(
    {
      runEvery: moving ? [pollSeconds, "seconds"] : undefined,
      handler: async () => {
        queryClient.invalidate(jobKey);
      },
    },
    [moving, pollSeconds, context.hostJobId],
  );

  return {
    renderForStep: (step) => {
      if (!canReadCode || !step.id) return null;
      const branch = grouped.branches.get(step.id);
      if (branch) {
        const tracked = tracks.get(branch.branch)!;
        const last = branch.commits.findLast((commit) => commit.sha);
        const pr = tracked.pr;
        // A GitHub repository's diff is its pull request; Lore Git's is the
        // commit in the code view.
        const onForge = pr?.url.startsWith("https://github.com/");
        return (
          <JobCommitCard
            projectSlug={context.projectSlug}
            branch={branch}
            track={tracked.track}
            {...(stats.data?.[branch.branch]
              ? {
                  stats: {
                    files: stats.data[branch.branch]!.files,
                    additions: stats.data[branch.branch]!.additions,
                    deletions: stats.data[branch.branch]!.deletions,
                  },
                }
              : {})}
            {...(onForge && pr
              ? {
                  diff: {
                    href: pr.url,
                    label: "pr" as const,
                    number: pr.number,
                  },
                }
              : last?.sha
                ? {
                    diff: {
                      // Several commits: the range the counts beside it
                      // cover; one: that commit.
                      href:
                        branch.commits.filter((it) => it.sha).length > 1 &&
                        stats.data?.[branch.branch]?.from
                          ? `/${context.projectSlug}/code/compare/${stats.data[branch.branch]!.from}...${last.sha}`
                          : `/${context.projectSlug}/code/commit/${last.sha}`,
                      label: "lore" as const,
                    },
                  }
                : {})}
          />
        );
      }
      const earlier = grouped.earlier.get(step.id);
      if (earlier) {
        return (
          <div
            data-testid="job-commit-earlier"
            className="text-muted-foreground flex items-center gap-1.5 px-1 text-[11px]"
          >
            <GitBranch aria-hidden="true" className="size-3" />
            <span className="font-mono">{earlier.branch}</span>
            {earlier.commits === 1
              ? tr("code.job.commit.pushedOne")
              : tr("code.job.commit.pushedCommits", {
                  args: [String(earlier.commits)],
                })}
          </div>
        );
      }
      return null;
    },
    renderFallback: () => null,
  };
};
