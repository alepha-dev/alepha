import { AlephaError } from "alepha";
import type { UserAccountToken } from "alepha/security";

import type { HostJobSummary } from "./HostJobs.ts";

/**
 * Input handed from `@lore/prompts` to `@lore/chat` when a prompt run or
 * free-text agent run starts a `host_jobs` row (`kind: "agent"`) so it is
 * backed by a project-shared `Job` Agent Session (#E236, #Q5597).
 */
export interface JobSessionStartInput {
  projectId: number;
  job: HostJobSummary;
  /**
   * Rendered prompt text posted as the session's opening message (without the
   * internal preamble boilerplate).
   */
  openingPrompt: string;
  /**
   * When continuing an ended job (`--continue`, reply-to-resume, or
   * `ContextLimitContinuation`), the predecessor `host_jobs.id` so the
   * continuation appends into the same `Job` session room.
   */
  continueJobId?: string;
  /**
   * Set when the caller (e.g. reply-to-resume) already persisted the user's
   * reply message in the session room so `ensureSession` does not duplicate it.
   */
  replyMessageId?: string;
  /**
   * The job-mode bot that owns the session (#E240): `chat_rooms.agent` and
   * its answers' `agent`. Absent or not a registered job-mode bot, `job`.
   * A continuation keeps the room's own.
   */
  bot?: string;
}

export interface JobSessionRef {
  roomId: string;
  answerMessageId?: string;
}

/**
 * Contract `@lore/chat` fills so `@lore/prompts` and core's `HostJobController`
 * can bind agent jobs to `Job` Agent Sessions and resolve job -> session URLs
 * without importing `@lore/chat` (#E236, #Q5597).
 */
export interface JobSessionHandler {
  ensureSession(input: JobSessionStartInput): Promise<JobSessionRef>;
  roomIdForJob(jobId: string): Promise<string | undefined>;
  roomIdsForJobs(jobIds: string[]): Promise<Map<string, string>>;
  /**
   * The jobs whose session waits on a question the job asked (#Q5764).
   */
  waitingJobs(jobIds: string[]): Promise<Set<string>>;
  /**
   * The latest job of a job's session, when it is another one (#Q6825).
   */
  latestJobId(jobId: string): Promise<string | undefined>;
}

/**
 * Input handed from `@lore/chat` to `@lore/prompts` when a member replies in
 * an ended `Job` session to resume it in the same machine, workspace, and
 * branch (#E236, #Q5598).
 */
export interface JobSessionResumeInput {
  projectId: number;
  job: HostJobSummary;
  user: UserAccountToken;
  replyText: string;
  replyMessageId: string;
  freshSession?: boolean;
}

/**
 * Contract `@lore/prompts` fills so `@lore/chat` can check the prompt's
 * permission for mid-run steering and resume ended `Job` sessions without
 * importing `@lore/prompts` (#E236, #Q5598).
 */
export interface JobSessionPromptBridge {
  permissionForJob(projectId: number, job: HostJobSummary): Promise<string>;
  resumeFromReply(
    input: JobSessionResumeInput,
  ): Promise<{ jobId: string; roomId?: string }>;
}

/**
 * Deep-link target for a `kind: "ci"` host job (`Code > CI > Run`), filled by
 * `@lore/build`'s `CiOrchestratorService` so `/jobs/:jobId` redirects and job
 * tables open CI runs directly (#E236, #Q5600).
 */
export interface JobCiRunTarget {
  runId: string;
}

/**
 * Core port connecting `@lore/prompts`, `@lore/build`, and `HostJobController`
 * to `@lore/chat`'s `JobSessionService` with zero cross-package imports
 * (#E236, #Q5597, #Q5598, #Q5600).
 */
export class JobSessions {
  protected handler?: JobSessionHandler;
  protected promptBridge?: JobSessionPromptBridge;
  protected ciRunResolver?: (
    jobIds: string[],
  ) => Promise<Map<string, JobCiRunTarget>>;

  public register(handler: JobSessionHandler): void {
    if (this.handler) {
      throw new AlephaError("A job session handler is already registered");
    }
    this.handler = handler;
  }

  public registerPromptBridge(bridge: JobSessionPromptBridge): void {
    if (this.promptBridge) {
      throw new AlephaError(
        "A job session prompt bridge is already registered",
      );
    }
    this.promptBridge = bridge;
  }

  public registerCiRunResolver(
    resolver: (jobIds: string[]) => Promise<Map<string, JobCiRunTarget>>,
  ): void {
    this.ciRunResolver = resolver;
  }

  public get available(): boolean {
    return this.handler !== undefined;
  }

  public async ensureSession(
    input: JobSessionStartInput,
  ): Promise<JobSessionRef | undefined> {
    if (!this.handler) return undefined;
    return this.handler.ensureSession(input);
  }

  public async roomIdForJob(jobId: string): Promise<string | undefined> {
    if (!this.handler) return undefined;
    return this.handler.roomIdForJob(jobId);
  }

  public async roomIdsForJobs(jobIds: string[]): Promise<Map<string, string>> {
    if (!this.handler || jobIds.length === 0) return new Map();
    return this.handler.roomIdsForJobs(jobIds);
  }

  /**
   * The jobs whose session waits on a person: a question the job asked
   * through `ask` that nobody answered yet (#E245, #Q5764).
   */
  public async waitingJobs(jobIds: string[]): Promise<Set<string>> {
    if (!this.handler || jobIds.length === 0) return new Set();
    return this.handler.waitingJobs(jobIds);
  }

  /**
   * The job an ended one's session went on in (#Q6825): a context limit, a
   * lost machine or an answered question starts a new job in the same
   * session. `undefined` when this one is still its latest.
   */
  public async latestJobId(jobId: string): Promise<string | undefined> {
    return this.handler?.latestJobId(jobId);
  }

  public async ciRunTargetsForJobs(
    jobIds: string[],
  ): Promise<Map<string, JobCiRunTarget>> {
    if (!this.ciRunResolver || jobIds.length === 0) return new Map();
    return this.ciRunResolver(jobIds);
  }

  public async permissionForJob(
    projectId: number,
    job: HostJobSummary,
  ): Promise<string> {
    if (!this.promptBridge) return "machine:update";
    return this.promptBridge.permissionForJob(projectId, job);
  }

  public async resumeFromReply(
    input: JobSessionResumeInput,
  ): Promise<{ jobId: string; roomId?: string }> {
    if (!this.promptBridge) {
      throw new AlephaError("No job session prompt bridge is registered");
    }
    return this.promptBridge.resumeFromReply(input);
  }
}
