import { AlephaError } from "alepha";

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
}

/**
 * Core port connecting `@lore/prompts` and `HostJobController` to `@lore/chat`'s
 * `JobSessionService` with zero cross-package imports (#E236, #Q5597).
 */
export class JobSessions {
  protected handler?: JobSessionHandler;

  public register(handler: JobSessionHandler): void {
    if (this.handler) {
      throw new AlephaError("A job session handler is already registered");
    }
    this.handler = handler;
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
}
