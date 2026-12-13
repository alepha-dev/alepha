import type { DetailAsideRow } from "@alepha/ui/shell";
import {
  agentSpecOf,
  type AgentTranscriptTotals,
  type HostJobResource,
} from "@lore/core/schemas";
import type { I18n } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";

export interface JobFacts {
  /**
   * What started it, as a person says it.
   */
  cause: DetailAsideRow[];
  /**
   * Where and with what it ran: host, agent and model, agent account.
   */
  ran: DetailAsideRow[];
  /**
   * What it read and on what code: source and credential, ref, branch and
   * commit.
   */
  code: DetailAsideRow[];
  /**
   * What it spent: tokens, turns and cost.
   */
  usage: DetailAsideRow[];
  /**
   * How long it ran, once it ended.
   */
  seconds?: number;
}

/**
 * A job's key facts as rows (#Q4731), read by the aside while the job runs
 * and by the transcript's header once it is done, so a fact is said the same
 * way in both places and never in both at once. A fact with no value is no
 * row.
 */
export const useJobFacts = (
  job: HostJobResource,
  options: { totals?: AgentTranscriptTotals; sessionModel?: string } = {},
): JobFacts => {
  const { tr } = useI18n<I18n, "en">();
  const row = (
    label: string,
    value: React.ReactNode | undefined,
  ): DetailAsideRow[] =>
    value === undefined || value === "" ? [] : [{ label, value }];
  const totals = options.totals;
  const cause =
    job.cause?.kind === "event"
      ? tr("jobs.cause.event", { args: [job.cause.event ?? ""] })
      : job.cause?.kind === "schedule"
        ? tr("jobs.cause.schedule")
        : job.cause?.kind === "continuation"
          ? job.cause.parentJobId
            ? tr("jobs.cause.continuation", {
                args: [job.cause.parentJobId.slice(0, 8)],
              })
            : tr("jobs.cause.continuationBare")
          : job.startedByName
            ? tr("jobs.cause.handBy", { args: [job.startedByName] })
            : tr("jobs.cause.hand");

  return {
    cause: row(tr("jobs.col.cause"), cause),
    ran: [
      ...row(tr("jobs.field.host"), job.machineSlug),
      // The agent and the model that ran (#Q4304): the one the run named,
      // else the one the agent CLI reported, as the server reads it once the
      // job ended or the page reads it from the transcript meanwhile.
      ...row(
        tr("jobs.field.agent"),
        joined(
          job.input.agent,
          job.input.model ?? job.model ?? options.sessionModel,
        ),
      ),
      // The agent account it signed in with (#Q4636), or `<Agent> (host)`
      // when it ran on a host sign-in (#Q4879).
      ...row(
        tr("jobs.field.agentAccount"),
        job.input.agentAccount?.name ??
          (!job.input.agentAccount && job.input.agent
            ? tr("agents.hostOption", {
                args: [agentSpecOf(job.input.agent)?.name ?? job.input.agent],
              })
            : undefined),
      ),
    ],
    code: [
      // What it read, and with which GitHub credential (#Q4365).
      ...row(
        tr("jobs.field.source"),
        joined(
          job.input.source
            ? {
                none: tr("jobs.source.none"),
                read: tr("jobs.source.read"),
                write: tr("jobs.source.write"),
              }[job.input.source.mode]
            : undefined,
          job.input.credential === "app"
            ? tr("jobs.github.app")
            : job.input.credential === "host"
              ? tr("jobs.github.host")
              : undefined,
        ),
      ),
      ...row(
        tr("jobs.field.code"),
        joined(
          job.input.source?.ref,
          job.input.source?.branch,
          job.commit?.slice(0, 12),
        ),
      ),
    ],
    // Tokens first (#Q4502): what a run spent, whatever the host pays.
    usage: row(
      tr("jobs.field.usage"),
      joined(
        totals?.inputTokens === undefined && totals?.outputTokens === undefined
          ? undefined
          : tr("jobs.usage.tokens", {
              args: [
                (totals?.inputTokens ?? 0).toLocaleString(),
                (totals?.outputTokens ?? 0).toLocaleString(),
              ],
            }),
        totals?.turns === undefined
          ? undefined
          : tr("jobs.usage.turns", { args: [String(totals.turns)] }),
        totals?.costUsd === undefined
          ? undefined
          : tr("jobs.usage.cost", {
              args: ["$" + totals.costUsd.toFixed(2)],
            }),
      ),
    ),
    ...(job.startedAt && job.endedAt
      ? {
          seconds: (Date.parse(job.endedAt) - Date.parse(job.startedAt)) / 1000,
        }
      : {}),
  };
};

const joined = (...parts: Array<string | undefined>) =>
  parts.filter((it) => it !== undefined && it !== "").join(" · ");
