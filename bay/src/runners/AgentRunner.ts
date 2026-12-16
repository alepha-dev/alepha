import type { ChildProcess } from "node:child_process";
import { join } from "node:path";

import { $inject } from "alepha";

import { ConfigStore } from "../config/ConfigStore.ts";
import { seeDocs } from "../core/BayDocs.ts";
import { BayInfo } from "../core/BayInfo.ts";
import {
  AcpClient,
  AcpSession,
  CHAT_IDLE_MILLIS,
  ChunkMerger,
} from "./AcpClient.ts";
import { adapterFor, type AgentRun, JOB_KEY_ENV } from "./adapters.ts";
import { claudeUsageTimeline } from "./claudeTimeline.ts";
import { copilotQuotaLine } from "./copilotQuota.ts";
import { GitCredentials } from "./GitCredentials.ts";
import {
  claudeSettingsFiles,
  claudeSettingsOverride,
  copilotHostMcpServers,
  copilotProviderOverride,
} from "./hostChecks.ts";
import { formatBytes, type JobCgroup, JobCgroups } from "./JobCgroups.ts";
import {
  DEFAULT_JOB_IDLE_SECONDS,
  IdleError,
  IdleGuard,
  InputCloser,
  type JobInput,
} from "./JobInput.ts";
import type { JobLog } from "./JobLog.ts";
import {
  CHECK_PROMPT,
  type JobGitHub,
  type JobSpec,
  laneOf,
} from "./jobSpec.ts";
import { ProcessRunner } from "./ProcessRunner.ts";
import { ClaudeResult, type JobTotals, LineSplitter } from "./results.ts";
import { stripImages } from "./stripImages.ts";
import { ToolProbes } from "./ToolProbes.ts";
import { Workspaces } from "./Workspaces.ts";

export interface RunJob {
  id: string;
  spec: JobSpec;
  log: JobLog;
  input: JobInput;
  /** Aborted by a cancel or the deadline; `reason` says which. */
  signal: AbortSignal;
  dataDir: string;
  renewGitHub?: () => Promise<JobGitHub>;
}

export interface RunOutcome {
  exitCode?: number;
  commit?: string;
  warning?: string;
  result?: string;
  errorResult?: string;
  totals?: JobTotals;
  /** What stopped the run before an exit: a refusal, an idle kill. */
  error?: Error;
  /** `memory` when the kernel killed the job's cgroup (#Q5280). */
  killedBy?: "memory";
}

/** Once its input closed on its last turn, a CLI has this long to exit. */
export const FINISH_GRACE_MILLIS = 60_000;

/** The guide section a refused agent job points at (#Q5268). */
export const AGENTS_DOCS = "lore-connector#agents";

/** How often a capped job's memory is looked at (#Q5271). */
export const JOB_MEMORY_SAMPLE_MILLIS = 2_000;

/**
 * What an OOM-killed job's reason adds (#Q5271): the most it used, and its
 * largest process at its most-memory sample, so the step that went over
 * can be told without a reproduction.
 */
export const oomDetail = (cgroup: JobCgroup): string => {
  const parts: string[] = [];
  const peak = cgroup.peak();
  if (peak) parts.push(`peak ${formatBytes(peak)}`);
  const top = cgroup.largest();
  if (top) {
    parts.push(
      `largest process ${top.command} (pid ${top.pid}, ${formatBytes(top.rss)} of the job's ${formatBytes(top.total)})`,
    );
  }
  return parts.length ? ` (${parts.join("; ")})` : "";
};

export const agentRunOf = (spec: JobSpec): AgentRun => {
  if (spec.kind === "check") return { prompt: CHECK_PROMPT, model: spec.model };
  const adapter = adapterFor(spec.agent);
  const json = spec.output === "json";
  return {
    prompt: spec.prompt ?? "",
    model: spec.model,
    mcpUrl: spec.mcpUrl,
    json,
    ...(adapter.sessions && spec.session
      ? { sessionId: spec.session.id, resume: spec.session.resume }
      : {}),
    input: adapter.messages && !adapter.acp && !json,
    partialMessages: laneOf(spec) === "chat",
  };
};

/**
 * Runs one job to its end: the agent CLI the spec names, as the jobs user,
 * in the workspace prepared for it, its output spooled to the job's log and
 * its final reply read from the same stream.
 */
export class AgentRunner {
  protected readonly runner = $inject(ProcessRunner);
  protected readonly workspaces = $inject(Workspaces);
  protected readonly config = $inject(ConfigStore);
  protected readonly info = $inject(BayInfo);
  protected readonly probes = $inject(ToolProbes);
  protected readonly cgroups = $inject(JobCgroups);

  /** Seams for the tests. */
  public settingsFiles = claudeSettingsFiles;
  public copilotHome = (home: string) => join(home, ".copilot");
  public killGraceMillis = ProcessRunner.KILL_GRACE_MILLIS;
  public finishGraceMillis = FINISH_GRACE_MILLIS;
  public chatIdleMillis = CHAT_IDLE_MILLIS;

  public async run(job: RunJob): Promise<RunOutcome> {
    const { spec, log } = job;
    const out: RunOutcome = {};
    const user = await this.runner.jobsUser();
    const adapter = adapterFor(spec.agent);
    let bin: string;
    try {
      bin = this.runner.lookPath(user.home, adapter.binary);
    } catch (error) {
      throw new Error(
        `the agent CLI ${adapter.binary} is not installed for ${user.name}: ${(error as Error).message}; ${seeDocs(AGENTS_DOCS)}`,
      );
    }
    if (spec.agentAccount && adapter.name === "claude") {
      const why = claudeSettingsOverride(
        this.settingsFiles(user.home),
        spec.agentAccount.env,
      );
      if (why) throw new Error(`${why}; ${seeDocs(AGENTS_DOCS)}`);
    }
    if (adapter.name === "copilot" && spec.kind === "agent") {
      const why = copilotProviderOverride(this.copilotHome(user.home));
      if (why) throw new Error(`${why}; ${seeDocs(AGENTS_DOCS)}`);
    }

    await this.probes.requireSignedIn(user, spec);

    let credentials: GitCredentials | undefined;
    let release: (() => Promise<string | undefined>) | undefined;
    try {
      if (spec.github) {
        credentials = await GitCredentials.prepare(
          this.runner,
          user,
          job.id,
          spec.github,
        );
        if (job.renewGitHub) credentials.keepFresh(job.renewGitHub, log);
      }
      let dir = user.home;
      if (spec.kind === "agent") {
        const prepared = await this.workspaces.prepare(
          { user, credentials, signal: job.signal },
          spec,
          log,
        );
        dir = prepared.dir;
        out.commit = prepared.commit;
        release = prepared.release;
      }
      if (job.signal.aborted) return out;
      await this.execute(job, out, { user, bin, dir, credentials });
      return out;
    } finally {
      if (release)
        out.warning = await release().catch(
          (error) => `the workspace could not be released: ${error.message}`,
        );
      await credentials?.drop(this.runner);
    }
  }

  protected async execute(
    job: RunJob,
    out: RunOutcome,
    ctx: {
      user: Awaited<ReturnType<ProcessRunner["jobsUser"]>>;
      bin: string;
      dir: string;
      credentials?: GitCredentials;
    },
  ): Promise<void> {
    const { spec, log, input } = job;
    const adapter = adapterFor(spec.agent);
    const run = agentRunOf(spec);
    const isAgent = spec.kind === "agent";
    const isChat = isAgent && laneOf(spec) === "chat";
    const env: Record<string, string> = {
      ...this.runner.env(ctx.user),
      ...adapter.env,
    };
    const copilotHost = this.config.current.runners.copilotHost;
    if (adapter.name === "copilot" && copilotHost)
      env.COPILOT_GH_HOST = copilotHost;
    if (isAgent && !adapter.acp && spec.key) env[JOB_KEY_ENV] = spec.key;
    if (spec.agentAccount) env[spec.agentAccount.env] = spec.agentAccount.value;
    if (ctx.credentials)
      Object.assign(
        env,
        ctx.credentials.agentEnv(this.runner.pathDirs(ctx.user.home)),
      );

    if (spec.kind === "check") {
      const version = await this.runner.tool(
        ctx.user,
        adapter.binary,
        adapter.versionArgs,
      );
      log.step(`${adapter.name} ${version.stdout.trim().split("\n")[0] ?? ""}`);
    }

    const reader = isAgent ? adapter.result() : undefined;
    let stopReason: Error | undefined;
    let lingered = false;
    let child: ChildProcess | undefined;
    const stop = (reason: Error, hard = false) => {
      stopReason ??= reason;
      this.runner.killGroup(child?.pid, hard);
      if (!hard)
        setTimeout(
          () => this.runner.killGroup(child?.pid, true),
          this.killGraceMillis,
        ).unref?.();
    };

    let guard: IdleGuard | undefined;
    const idleSeconds = spec.idleSeconds || DEFAULT_JOB_IDLE_SECONDS;
    const writeOut = (text: string) => log.write("stdout", text);
    let acp: AcpClient | undefined;
    let merger: ChunkMerger | undefined;
    if (isAgent && adapter.acp) {
      merger = new ChunkMerger(writeOut, isChat);
      let session: AcpSession | undefined;
      if (run.sessionId) {
        session = new AcpSession(
          AcpSession.file(job.dataDir, spec.project, run.sessionId),
          run.resume === true,
        );
        if (session.resume && !session.agentId()) {
          session.resume = false;
          log.note(
            `no conversation ${run.sessionId} recorded on this bay: a new one starts`,
          );
        }
      }
      acp = new AcpClient({
        cwd: ctx.dir,
        prompt: run.prompt,
        mcpUrl: run.mcpUrl,
        key: spec.key,
        model: adapter.acpModel ? run.model : undefined,
        version: this.info.version,
        session,
        keepOpen: isChat,
        idleMillis: this.chatIdleMillis,
        logOwn: (line) => {
          merger?.flush();
          writeOut(line);
        },
        note: (line) => log.note(line),
        onTurnEnd: () => guard?.pause(),
        onTurnStart: () => guard?.resume(),
      });
      input.openAcp(acp);
      if (adapter.name === "copilot") {
        const names = copilotHostMcpServers(this.copilotHome(ctx.user.home));
        if (names.length > 0)
          log.note(
            `the jobs user's Copilot MCP servers load beside Lore's: ${names.join(", ")}`,
          );
      }
    }

    let closer: InputCloser | undefined;
    let chatTimer: ReturnType<typeof setTimeout> | undefined;
    if (run.input) {
      const finish = () => {
        input.close();
        guard?.pause();
        setTimeout(() => {
          lingered = true;
          stop(new Error("finished"));
        }, this.finishGraceMillis).unref?.();
      };
      closer = new InputCloser(
        finish,
        isChat
          ? {
              onTurnEnd: () => {
                guard?.pause();
                clearTimeout(chatTimer);
                chatTimer = setTimeout(() => {
                  input.close();
                  log.note(
                    `chat session idle for ${Math.round(this.chatIdleMillis / 60_000)} min: closing input`,
                  );
                }, this.chatIdleMillis);
              },
              onTurnStart: () => {
                clearTimeout(chatTimer);
                guard?.resume();
              },
            }
          : undefined,
      );
      if (isChat) {
        input.onSend = () => {
          clearTimeout(chatTimer);
          guard?.resume();
        };
      }
    }

    // The host login's quota, from a job on it (never one on an account).
    const hostClaude = adapter.name === "claude" && !spec.agentAccount;
    const lines = new LineSplitter((line) => {
      if (hostClaude) this.probes.noteClaudeLine(ctx.user, line);
      reader?.line(line);
      acp?.line(line);
      closer?.line(line);
      const kept = isAgent ? stripImages(line) : line;
      if (merger) merger.line(kept);
      else writeOut(`${kept}\n`);
    });
    const plainOut = !isAgent;

    if (isAgent && (spec.output !== "json" || adapter.acp)) {
      guard = new IdleGuard(
        idleSeconds,
        (text) => input.send(text),
        (line) => log.note(line),
        (error) => stop(error),
      );
    }

    // Its own cgroup and memory cap (#Q5210): a job past it is killed
    // alone, never Bay and the apps beside it.
    const cgroup: JobCgroup | undefined = this.cgroups.create(job.id);
    if (cgroup) {
      log.step(`memory cap ${formatBytes(cgroup.limit)} (runners:memoryMax)`);
    }
    // What the job holds, sampled while it runs (#Q5271): an OOM kill ends
    // every process of it at once, so its reason names the largest one
    // from here.
    log.step(`agent ${adapter.name} started`);
    child = this.runner.spawn(ctx.user, ctx.bin, adapter.args(run), {
      cwd: ctx.dir,
      env,
      ...(cgroup ? { cgroup: cgroup.dir } : {}),
    });
    // Started once the spawn returned: a spawn that throws leaves no timer.
    const sampler = cgroup
      ? setInterval(() => cgroup.sample(), JOB_MEMORY_SAMPLE_MILLIS)
      : undefined;
    const onAbort = () =>
      stop(new Error(String(job.signal.reason ?? "aborted")));
    if (job.signal.aborted) onAbort();
    job.signal.addEventListener("abort", onAbort);

    child.stdout?.setEncoding("utf8").on("data", (text: string) => {
      guard?.output();
      if (plainOut) writeOut(text);
      else lines.write(text);
    });
    child.stderr?.setEncoding("utf8").on("data", (text: string) => {
      guard?.output();
      log.write("stderr", text);
    });
    child.stdin?.on("error", () => {});
    if (acp) {
      acp.start(
        (line) => child?.stdin?.write(line),
        () => child?.stdin?.end(),
      );
    } else if (run.input && child.stdin) {
      input.open(child.stdin, run.prompt);
    } else {
      child.stdin?.end();
    }

    const code = await new Promise<number | null>((resolve, reject) => {
      child!.on("error", reject);
      child!.on("exit", (exit) => resolve(exit));
    })
      .catch(async (error) => {
        await cgroup?.remove();
        throw error;
      })
      .finally(() => {
        clearInterval(sampler);
        job.signal.removeEventListener("abort", onAbort);
        guard?.end();
        clearTimeout(chatTimer);
        input.close();
      });
    if (cgroup) {
      if (cgroup.oomKilled()) {
        out.killedBy = "memory";
        out.error = new Error(
          `the job went over its memory cap of ${formatBytes(cgroup.limit)} (runners:memoryMax) and the kernel killed it${oomDetail(cgroup)}; Bay and its other jobs kept running`,
        );
        log.note(out.error.message);
      }
      await cgroup.remove();
    }
    // What the pipes still hold reaches the log; a descendant that keeps
    // them open is not waited for.
    await new Promise((resolve) => setTimeout(resolve, 50));
    lines.end();
    merger?.flush();
    // A Copilot account's monthly quota (#Q5257): its CLI no longer logs
    // it, so it is asked once the job is over, with the account's token,
    // and written as Bay's own line for Lore to keep on the account.
    if (isAgent && adapter.name === "copilot" && spec.agentAccount) {
      const quota = await this.probes
        .copilotAccountQuota(
          spec.agentAccount.value,
          this.config.current.runners.copilotHost,
        )
        .catch(() => undefined);
      if (quota) writeOut(copilotQuotaLine(quota));
    }
    log.endRedaction();

    if (code !== null) log.step(`agent exited with status ${code}`);
    if (stopReason instanceof IdleError && !out.error) out.error = stopReason;
    if (lingered)
      log.note(
        `the agent's CLI did not exit within ${Math.round(this.finishGraceMillis / 1000)} s of its last turn; Bay stopped its process group`,
      );

    const final = reader?.final();
    if (final && !final.isError) out.result = final.reply;
    else if (final?.isError && final.reply.trim())
      out.errorResult = final.reply;
    const totals = reader?.totals();
    // Which agent ran, and the account variable it signed in with (#Q5135):
    // what tells billed dollars from an estimate.
    if (totals) {
      out.totals = {
        ...totals,
        agent: adapter.name,
        ...(spec.agentAccount ? { accountEnv: spec.agentAccount.env } : {}),
      };
      // A Claude job's usage over time, from its transcript (#Q5165), so a
      // multi-quest job is split by what was spent, not by time.
      const session =
        run.sessionId ??
        (reader instanceof ClaudeResult ? reader.session : undefined);
      if (adapter.name === "claude" && session) {
        const timeline = await claudeUsageTimeline(
          ctx.user.home,
          ctx.dir,
          session,
        ).catch(() => undefined);
        if (timeline?.length) out.totals.timeline = timeline;
      }
    }
    out.exitCode = code ?? undefined;
    if (lingered) out.exitCode = out.result !== undefined ? 0 : 1;
    if (acp) {
      if (acp.failure && !out.errorResult) out.errorResult = acp.failure;
      if (out.errorResult && out.exitCode === 0) {
        out.exitCode = 1;
        log.note("the agent's last turn ended on an error");
      }
    }
  }
}
