import type { ChatMessageResource } from "@lore/chat/schemas";
import {
  type JobCiRun,
  JobCiRuns,
  type TraceRun,
  type TraceStepCard,
  TraceStepCards,
} from "@lore/core/schemas";
import { JobCiMatch } from "@lore/core/web";

import { JobRunView } from "../cards/JobRunView.ts";

/**
 * What a running step does, as far as its command says: it is named after it
 * ("Waiting on tests").
 */
export type SessionLiveTopic = "verify" | "tests" | "command" | "tool";

/**
 * One step of a job that runs now.
 */
export interface SessionLiveStep {
  id?: string;
  /**
   * The tool's name, as the trace labels it.
   */
  tool: string;
  topic: SessionLiveTopic;
  /**
   * The command without what it is started with (`cd`, `env`, `timeout`), or
   * the call's target.
   */
  label?: string;
  startedAt?: string;
  background: boolean;
  /**
   * How far its command says it is (#Q6543).
   */
  run?: TraceRun;
  /**
   * The number of the quest an update is about (#Q6592).
   */
  quest?: number;
}

/**
 * What a job does now (#Q6540): it thinks, runs a call, or ended its turn and
 * waits on what it runs in the background.
 */
export interface SessionLiveState {
  phase: "thinking" | "running" | "waiting";
  /**
   * When that began.
   */
  since?: string;
  /**
   * The step the state is about: the call in flight, or the background
   * command waited on.
   */
  main?: SessionLiveStep;
  /**
   * The CI run it waits on (#Q6574), whatever else the state is about.
   */
  ci?: JobCiRun;
  /**
   * Everything that runs now on its machine, oldest first.
   */
  steps: SessionLiveStep[];
}

type AgentRun = NonNullable<ChatMessageResource["agentRun"]>;
type AgentRunTool = NonNullable<AgentRun["tools"]>[number];

/**
 * Reads what a job does now from its session's messages: the steps and the
 * waits its running answer stores.
 */
export class SessionLive {
  public static read(
    messages: ReadonlyArray<ChatMessageResource>,
  ): SessionLiveState | undefined {
    const run = messages.findLast((it) => it.agentRun)?.agentRun;
    if (run?.status !== "running") return undefined;
    const steps = (run.tools ?? [])
      .filter((tool) => tool.state === "running")
      .map((tool) => SessionLive.stepOf(tool));

    const call = steps.findLast((step) => !step.background);
    if (call) {
      return { phase: "running", since: call.startedAt, main: call, steps };
    }
    const wait = run.waits?.at(-1);
    if (wait && wait.to === undefined && steps.length > 0) {
      const main = steps[steps.length - 1]!;
      return { phase: "waiting", since: wait.from, main, steps };
    }
    return { phase: "thinking", since: SessionLive.thinkingSince(run), steps };
  }

  /**
   * The state with the CI run the job waits on. A call answers at once and
   * the run goes on, so the job looks idle, or its turn is over, while it
   * moves. A command that says how far it is comes first.
   */
  public static withCi(
    live: SessionLiveState | undefined,
    runs: readonly JobCiRun[],
  ): SessionLiveState | undefined {
    const ci = JobCiRuns.latestMoving(runs);
    if (!ci || live?.main?.run) return live;
    if (live?.phase === "running") return { ...live, ci };
    return {
      phase: "waiting",
      since: ci.startedAt ?? ci.requestedAt,
      ci,
      steps: live?.steps ?? [],
    };
  }

  /**
   * The calls of an answer that start a CI run and where each is, or nothing.
   */
  public static ciStarters(message: ChatMessageResource): string | undefined {
    const starters = (message.agentRun?.tools ?? []).flatMap((tool, index) =>
      JobCiMatch.ciOf({
        name: tool.name,
        state: tool.state,
        detail: SessionLive.commandOf(tool) ?? tool.target,
      })
        ? [`${index}:${tool.state}`]
        : [],
    );
    return starters.length > 0 ? starters.join(" ") : undefined;
  }

  protected static commandOf(tool: AgentRunTool): string | undefined {
    return tool.card?.type === "shell" ||
      tool.card?.type === "tests" ||
      tool.card?.type === "git"
      ? tool.card.command
      : tool.kind === "shell"
        ? tool.target
        : undefined;
  }

  protected static stepOf(tool: AgentRunTool): SessionLiveStep {
    const command = SessionLive.commandOf(tool);
    const card = tool.card as TraceStepCard | undefined;
    const run = JobRunView.runOf(card);
    const quest =
      card?.type === "lore" && card.tool === "quest_update"
        ? card.number
        : undefined;
    const label = command ? SessionLive.commandLabel(command) : tool.target;
    return {
      ...(tool.id ? { id: tool.id } : {}),
      tool: tool.name,
      topic: command ? SessionLive.topicOf(command) : "tool",
      ...(label ? { label } : {}),
      ...(tool.startedAt ? { startedAt: tool.startedAt } : {}),
      background: tool.background === true,
      ...(run ? { run } : {}),
      ...(quest ? { quest } : {}),
    };
  }

  public static topicOf(command: string): SessionLiveTopic {
    if (TraceStepCards.isVerifyCommand(command)) return "verify";
    if (TraceStepCards.isTestCommand(command)) return "tests";
    return "command";
  }

  /**
   * What a command runs, on one line: the folder it moves to first and the
   * variables it sets are left out.
   */
  public static commandLabel(command: string): string {
    const programs = TraceStepCards.programs(command);
    return (
      programs.find((it) => TraceStepCards.isVerifyCommand(it)) ??
      programs.find((it) => TraceStepCards.isTestCommand(it)) ??
      programs.find((it) => !/^(?:cd|export|set)\s/.test(it)) ??
      command.trim()
    );
  }

  /**
   * The agent thinks since its last call ended, or since its last wait did.
   */
  protected static thinkingSince(run: AgentRun): string | undefined {
    let since = run.startedAt ? Date.parse(run.startedAt) : Number.NaN;
    const later = (ms: number) => {
      if (Number.isFinite(ms) && !(ms <= since)) since = ms;
    };
    for (const tool of run.tools ?? []) {
      if (!tool.startedAt) continue;
      later(
        Date.parse(tool.startedAt) +
          (tool.background ? 0 : (tool.durationMs ?? 0)),
      );
    }
    for (const wait of run.waits ?? []) {
      if (wait.to) later(Date.parse(wait.to));
    }
    return Number.isFinite(since) ? new Date(since).toISOString() : undefined;
  }
}
