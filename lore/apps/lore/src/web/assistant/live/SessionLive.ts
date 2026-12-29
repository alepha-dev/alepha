import type { ChatMessageResource } from "@lore/chat/schemas";
import {
  type TraceRun,
  type TraceStepCard,
  TraceStepCards,
} from "@lore/core/schemas";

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
   * Everything that runs now, oldest first.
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

  protected static stepOf(tool: AgentRunTool): SessionLiveStep {
    const command =
      tool.card?.type === "shell" ||
      tool.card?.type === "tests" ||
      tool.card?.type === "git"
        ? tool.card.command
        : tool.kind === "shell"
          ? tool.target
          : undefined;
    const run = JobRunView.runOf(tool.card as TraceStepCard | undefined);
    const label = command ? SessionLive.commandLabel(command) : tool.target;
    return {
      ...(tool.id ? { id: tool.id } : {}),
      tool: tool.name,
      topic: command ? SessionLive.topicOf(command) : "tool",
      ...(label ? { label } : {}),
      ...(tool.startedAt ? { startedAt: tool.startedAt } : {}),
      background: tool.background === true,
      ...(run ? { run } : {}),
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
