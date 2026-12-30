import type { ChildProcess } from "node:child_process";
import { join } from "node:path";

import type { MachineJobCiStep } from "@lore/core/machine";
import { AlephaError, $inject } from "alepha";

import { ConfigStore } from "../config/ConfigStore.ts";
import { BayDocs } from "../core/BayDocs.ts";
import { BayInfo } from "../core/BayInfo.ts";
import { adapterFor, type AgentRun, JOB_KEY_ENV } from "../helpers/adapters.ts";
import { claudeUsageTimeline } from "../helpers/claudeTimeline.ts";
import {
  claudeSettingsFiles,
  claudeSettingsOverride,
  copilotHostMcpServers,
  copilotProviderOverride,
} from "../helpers/hostChecks.ts";
import {
  type AgentJobSpec,
  CHECK_PROMPT,
  type CheckJobSpec,
  type JobGitHub,
  type JobSpec,
  laneOf,
} from "../helpers/jobSpec.ts";
import { stripAccountEmail } from "../helpers/stripAccountEmail.ts";
import { stripImages } from "../helpers/stripImages.ts";
import { AcpClient, AcpSession, ChunkMerger } from "./AcpClient.ts";
import { GitCredentials } from "./GitCredentials.ts";
import { type JobCgroup, JobCgroups } from "./JobCgroups.ts";
import {
  IdleError,
  IdleGuard,
  InputCloser,
  type JobInput,
} from "./JobInput.ts";
import type { JobLog } from "./JobLog.ts";
import { type JobTemp, ProcessRunner } from "./ProcessRunner.ts";
import { ProgressFeed } from "./ProgressFeed.ts";
import { StreamRedactor } from "./redact.ts";
import { ClaudeResult, type JobTotals, LineSplitter } from "./results.ts";
import { ToolProbes } from "./ToolProbes.ts";
import { Workspaces } from "./Workspaces.ts";
import { WriteCallStream } from "./WriteCallStream.ts";

export interface RunJob {
  id: string;
  spec: JobSpec;
  log: JobLog;
  input: JobInput;
  /** Aborted by a cancel or the deadline; `reason` says which. */
  signal: AbortSignal;
  dataDir: string;
  /** What its log hides (`Runners.secretsOf`). */
  secrets?: string[];
  /** Where its temp files go (#Q6209); the host's when there is none. */
  temp?: JobTemp;
  renewGitHub?: () => Promise<JobGitHub>;
  /** Called once workspace preparation resolves a commit/ref (#Q5416). */
  onPrepared?: (prepared: { commit?: string; ref?: string }) => void;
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
  /** Per-step outcomes for a `kind: "ci"` job (#Q5505). */
  ciSteps?: MachineJobCiStep[];
}

/**
 * Runs one job to its end: the agent CLI the spec names, as the jobs user,
 * in the workspace prepared for it, its output spooled to the job's log and
 * its final reply read from the same stream.
 */
export class AgentRunner {
  /** Once its input closed on its last turn, a CLI has this long to exit. */
  public static readonly FINISH_GRACE_MILLIS = 60_000;

  /** The guide section a refused agent job points at (#Q5268). */
  public static readonly AGENTS_DOCS = "lore-connector#agents";

  /** How often a capped job's memory is looked at (#Q5271). */
  public static readonly JOB_MEMORY_SAMPLE_MILLIS = 2_000;

  /**
   * What an OOM-killed job's reason adds (#Q5271): the most it used, and its
   * largest process at its most-memory sample, so the step that went over
   * can be told without a reproduction.
   */
  public static oomDetail(cgroup: JobCgroup): string {
    const parts: string[] = [];
    const peak = cgroup.peak();
    if (peak) parts.push(`peak ${JobCgroups.formatBytes(peak)}`);
    const top = cgroup.largest();
    if (top) {
      parts.push(
        `largest process ${top.command} (pid ${top.pid}, ${JobCgroups.formatBytes(top.rss)} of the job's ${JobCgroups.formatBytes(top.total)})`,
      );
    }
    return parts.length ? ` (${parts.join("; ")})` : "";
  }

  public static agentRunOf(spec: AgentJobSpec | CheckJobSpec): AgentRun {
    if (spec.kind === "check")
      return { prompt: CHECK_PROMPT, model: spec.model };
    const adapter = adapterFor(spec.agent);
    const json = spec.output === "json";
    const input = adapter.messages && !adapter.acp && !json;
    return {
      prompt: spec.prompt ?? "",
      model: spec.model,
      mcpUrl: spec.mcpUrl,
      json,
      ...(adapter.sessions && spec.session
        ? { sessionId: spec.session.id, resume: spec.session.resume }
        : {}),
      input,
      // A chat's log keeps them all; a job's, the calls to Lore it writes.
      partialMessages: laneOf(spec) === "chat" || (input && !!spec.mcpUrl),
    };
  }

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
  public finishGraceMillis = AgentRunner.FINISH_GRACE_MILLIS;
  public settleMillis = InputCloser.SETTLE_MILLIS;
  public chatIdleMillis = AcpClient.CHAT_IDLE_MILLIS;
  public progressTickMillis = ProgressFeed.TICK_MILLIS;

  public async run(job: RunJob): Promise<RunOutcome> {
    if (job.spec.kind === "ci") {
      throw new AlephaError('AgentRunner does not run kind "ci" jobs');
    }
    const { spec, log } = job;
    const agentSpec: AgentJobSpec | CheckJobSpec = spec;
    const out: RunOutcome = {};
    const user = await this.runner.jobsUser();
    const adapter = adapterFor(agentSpec.agent);
    let bin: string;
    try {
      bin = this.runner.lookPath(user.home, adapter.binary);
    } catch (error) {
      throw new AlephaError(
        `the agent CLI ${adapter.binary} is not installed for ${user.name}: ${(error as Error).message}; ${BayDocs.seeDocs(AgentRunner.AGENTS_DOCS)}`,
      );
    }
    if (agentSpec.agentAccount && adapter.name === "claude") {
      const why = claudeSettingsOverride(
        this.settingsFiles(user.home),
        agentSpec.agentAccount.env,
      );
      if (why)
        throw new AlephaError(
          `${why}; ${BayDocs.seeDocs(AgentRunner.AGENTS_DOCS)}`,
        );
    }
    if (adapter.name === "copilot" && agentSpec.kind === "agent") {
      const why = copilotProviderOverride(this.copilotHome(user.home));
      if (why)
        throw new AlephaError(
          `${why}; ${BayDocs.seeDocs(AgentRunner.AGENTS_DOCS)}`,
        );
    }

    await this.probes.requireSignedIn(user, agentSpec);

    let credentials: GitCredentials | undefined;
    let release: (() => Promise<string | undefined>) | undefined;
    try {
      if (agentSpec.github) {
        credentials = await GitCredentials.prepare(
          this.runner,
          user,
          job.id,
          agentSpec.github,
          { repository: agentSpec.source?.repository },
        );
        if (job.renewGitHub) credentials.keepFresh(job.renewGitHub, log);
      }
      let dir = user.home;
      if (agentSpec.kind === "agent") {
        const prepared = await this.workspaces.prepare(
          { user, credentials, signal: job.signal, temp: job.temp },
          agentSpec,
          log,
        );
        dir = prepared.dir;
        out.commit = prepared.commit;
        release = prepared.release;
        if (prepared.commit || prepared.ref) {
          job.onPrepared?.({
            commit: prepared.commit,
            ref: prepared.ref,
          });
        }
      }
      if (job.signal.aborted) return out;
      await this.execute(job, agentSpec, out, { user, bin, dir, credentials });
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
    spec: AgentJobSpec | CheckJobSpec,
    out: RunOutcome,
    ctx: {
      user: Awaited<ReturnType<ProcessRunner["jobsUser"]>>;
      bin: string;
      dir: string;
      credentials?: GitCredentials;
    },
  ): Promise<void> {
    const { log, input } = job;
    const adapter = adapterFor(spec.agent);
    const run = AgentRunner.agentRunOf(spec);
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
    // The run's API key, for the `lore` CLI the agent may run: it reaches
    // the job's project on the Lore this job came from, and nothing else.
    if (isAgent && spec.runKey && spec.mcpUrl) {
      env.LORE_API_KEY = spec.runKey;
      env.LORE_URL = new URL(spec.mcpUrl).origin;
    }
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

    // What reads its output as it comes also reads what its commands say of
    // themselves; one reply as JSON has no room for other lines.
    const streams = isAgent && (spec.output !== "json" || adapter.acp);
    const progressFile =
      streams && job.temp ? ProgressFeed.path(job.temp.dir) : undefined;
    if (progressFile) env[ProgressFeed.ENV] = progressFile;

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
    const idleSeconds = spec.idleSeconds || IdleGuard.DEFAULT_IDLE_SECONDS;
    const writeOut = (text: string) => log.write("stdout", text);
    let acp: AcpClient | undefined;
    let merger: ChunkMerger | undefined;
    // A whole line of Bay's own between two of the agent's.
    const writeOwn = (line: string) => {
      merger?.flush();
      writeOut(line);
    };
    if (isAgent && adapter.acp) {
      merger = new ChunkMerger(writeOut, isChat);
      let session: AcpSession | undefined;
      if (run.sessionId) {
        session = new AcpSession(
          AcpSession.file(job.dataDir, spec.project, run.sessionId),
          run.resume === true,
        );
        // A chat is not started anew in silence: Lore sent it a later turn's
        // prompt, without its instructions. The resume fails, and Lore starts
        // the conversation again (#Q6326).
        if (session.resume && !session.agentId() && !isChat) {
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
        modelMethod: adapter.acpModel,
        version: this.info.version,
        session,
        keepOpen: isChat,
        idleMillis: this.chatIdleMillis,
        logOwn: writeOwn,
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
    let finishTimer: ReturnType<typeof setTimeout> | undefined;
    if (run.input) {
      closer = new InputCloser(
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
          : {
              onTurnEnd: () => {
                input.close();
                guard?.pause();
                clearTimeout(finishTimer);
                finishTimer = setTimeout(() => {
                  lingered = true;
                  stop(new AlephaError("finished"));
                }, this.finishGraceMillis);
                finishTimer.unref?.();
              },
              // Its input is closed, but the CLI still works (#Q5957): it
              // exits by itself once that turn ends.
              onTurnStart: () => {
                clearTimeout(finishTimer);
                guard?.resume();
              },
            },
        isChat,
        this.settleMillis,
      );
      if (isChat) {
        input.onSend = () => {
          clearTimeout(chatTimer);
          guard?.resume();
        };
      } else {
        input.onSend = () => closer?.sent();
      }
    }

    // The host login's quota, from a job on it (never one on an account).
    const hostClaude = adapter.name === "claude" && !spec.agentAccount;
    const calls =
      run.input && run.partialMessages && !isChat
        ? new WriteCallStream(
            writeOut,
            () => new StreamRedactor(job.secrets ?? []),
          )
        : undefined;
    const lines = new LineSplitter((line) => {
      if (hostClaude) this.probes.noteClaudeLine(ctx.user, line);
      reader?.line(line);
      acp?.line(line);
      closer?.line(line);
      if (calls?.line(line)) return;
      const kept = isAgent ? stripAccountEmail(stripImages(line)) : line;
      if (merger) merger.line(kept);
      else writeOut(`${kept}\n`);
    });
    const plainOut = !isAgent;

    if (streams) {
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
      log.step(
        `memory cap ${JobCgroups.formatBytes(cgroup.limit)} (runners:memoryMax)`,
      );
    }
    // What the job holds, sampled while it runs (#Q5271): an OOM kill ends
    // every process of it at once, so its reason names the largest one
    // from here.
    log.step(`agent ${adapter.name} started`);
    child = this.runner.spawn(ctx.user, ctx.bin, adapter.args(run), {
      cwd: ctx.dir,
      env,
      temp: job.temp,
      ...(cgroup ? { cgroup: cgroup.dir } : {}),
    });
    // Started once the spawn returned: a spawn that throws leaves no timer.
    const sampler = cgroup
      ? setInterval(() => cgroup.sample(), AgentRunner.JOB_MEMORY_SAMPLE_MILLIS)
      : undefined;
    const progress = progressFile
      ? new ProgressFeed(progressFile, {
          write: writeOwn,
          onProgress: () => guard?.output(),
        })
      : undefined;
    progress?.start(this.progressTickMillis);
    const onAbort = () =>
      stop(new AlephaError(String(job.signal.reason ?? "aborted")));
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
        progress?.end();
        await cgroup?.remove();
        throw error;
      })
      .finally(() => {
        clearInterval(sampler);
        job.signal.removeEventListener("abort", onAbort);
        guard?.end();
        clearTimeout(chatTimer);
        closer?.end();
        clearTimeout(finishTimer);
        input.close();
      });
    if (cgroup) {
      if (cgroup.oomKilled()) {
        out.killedBy = "memory";
        out.error = new AlephaError(
          `the job went over its memory cap of ${JobCgroups.formatBytes(cgroup.limit)} (runners:memoryMax) and the kernel killed it${AgentRunner.oomDetail(cgroup)}; Bay and its other jobs kept running`,
        );
        log.note(out.error.message);
      }
      await cgroup.remove();
    }
    // What the pipes still hold reaches the log; a descendant that keeps
    // them open is not waited for.
    await new Promise((resolve) => setTimeout(resolve, 50));
    lines.end();
    progress?.end();
    merger?.flush();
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
    // Stopped by Bay after its last turn: it succeeded if it said something.
    if (lingered) {
      out.exitCode = out.result?.trim() ? 0 : 1;
      if (out.exitCode)
        out.errorResult ??=
          "its last turn said nothing and its CLI did not exit, so Bay stopped it";
    }
    if (acp) {
      // The same error with the call it answered, where the reader has only
      // the agent's words (`Invalid params`).
      if (
        acp.failure &&
        (!out.errorResult || acp.failure.includes(out.errorResult))
      )
        out.errorResult = acp.failure;
      if (out.errorResult && out.exitCode === 0) {
        out.exitCode = 1;
        log.note("the agent's last turn ended on an error");
      }
    }
  }
}
