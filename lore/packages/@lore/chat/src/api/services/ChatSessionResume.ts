import { HostJobs, type HostJobSummary } from "@lore/core/api";
import { $inject } from "alepha";

import type { ChatSession } from "../entities/chatSessions.ts";

/**
 * Whether a session's next job can resume its conversation (#Q6322).
 *
 * `chat_sessions.started` says a job was launched, not that its agent ran: a
 * job stopped or failed before the agent opened the conversation leaves
 * nothing on the host, and resuming it fails for good. The last job says
 * which it is: a first one opened the conversation or did not, a resumed one
 * was refused or not.
 */
export class ChatSessionResume {
  /**
   * Why Bay failed a resumed ACP job (`bay/src/runners/AcpClient.ts`): its
   * agent refused the conversation, or Bay holds no record of it (#Q6326).
   */
  protected static readonly ACP_REFUSALS = [
    "could not load the session",
    "no record of the session to resume",
  ];

  protected readonly hostJobs = $inject(HostJobs);

  /**
   * Reads the last job's log only when nothing cheaper answers: a job that
   * succeeded, a first job that finished a turn, or one whose model Claude
   * Code named in its first line, ran its agent.
   */
  public async canResume(session: ChatSession): Promise<boolean> {
    if (!session.started) return false;
    const [last] = await this.hostJobs.ofSubject(
      session.projectId,
      "chat_session",
      session.sessionId,
      1,
    );
    // No job of its own: a session opened by a prompt's run (#Q4900).
    if (!last || last.status === "succeeded") return true;
    if (last.input.session?.resume) {
      return last.status !== "failed" || !(await this.refused(last));
    }
    if (session.turns) return true;
    if (session.agentCli === "claude" && session.model) return true;
    return this.opened(await this.stdoutOf(last), session.agentCli);
  }

  /**
   * Whether the agent answered that it holds no such conversation.
   */
  protected async refused(job: HostJobSummary): Promise<boolean> {
    const { reason } = job;
    if (ChatSessionResume.ACP_REFUSALS.some((it) => reason?.includes(it))) {
      return true;
    }
    return this.records(await this.stdoutOf(job)).some(
      (it) =>
        it.type === "result" &&
        it.startup_failure_reason === "resume_target_not_found",
    );
  }

  /**
   * Whether the agent opened its conversation: Claude Code's `init` line or
   * anything it said after it, and over ACP the first prompt Bay sent. A
   * session the agent only named holds nothing: Bay sets its model before it
   * prompts, which the agent may refuse.
   */
  protected opened(stdout: string, agentCli: string): boolean {
    return this.records(stdout).some((it) => {
      if (agentCli === "claude") {
        return (
          (it.type === "system" && it.subtype === "init") ||
          it.type === "stream_event" ||
          it.type === "assistant"
        );
      }
      return it.method === "session/prompt" || it.method === "session/update";
    });
  }

  protected async stdoutOf(job: HostJobSummary): Promise<string> {
    return this.hostJobs.text(job.id, "stdout");
  }

  /**
   * The JSON objects of a log, one per line; anything else is left out.
   */
  protected records(stdout: string): Array<Record<string, unknown>> {
    return stdout.split("\n").flatMap((line) => {
      if (!line.startsWith("{")) return [];
      try {
        return [JSON.parse(line) as Record<string, unknown>];
      } catch {
        return [];
      }
    });
  }
}
