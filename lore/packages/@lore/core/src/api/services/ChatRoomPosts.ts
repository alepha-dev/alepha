import { AlephaError } from "alepha";

/**
 * Payload handed from `@lore/prompts` to `@lore/chat` when a succeeded prompt
 * run carrying a `room` arg posts its reply into a chat room (#E202, #Q4900).
 */
export interface ChatRoomPostReplyInput {
  projectId: number;
  /** Target room UUID or `"personal"` for the starter's own session for this prompt (#Q6373). */
  roomId: string;
  /** The prompt that ran: `"personal"` keeps one session per prompt, titled after it (a built-in's title is the registry's). */
  prompt: { name: string; title?: string };
  /** Bot handle that posts the reply (`"lore"` when absent). */
  agentHandle?: string;
  /** Markdown reply body produced by the prompt run. */
  body: string;
  /** Prompt run's host job id. */
  jobId: string;
  /** Prompt run's agent session id when a session-capable CLI ran it. */
  sessionId?: string;
  /** Agent host id where `sessionId` lives on disk. */
  hostId?: string;
  /** Agent CLI (`claude`, `copilot`, etc.) that ran the prompt. */
  agentCli?: string;
  /** Exact Bay workspace (`job.input.workspace`) for `--resume` continuation. */
  workspace?: string;
  /** User who started or owns the prompt trigger (for access check & session seeding). */
  startedBy: string;
}

export type ChatRoomPostReplyResult =
  | { posted: true; roomId: string; messageId: string }
  | { posted: false; reason: string };

export interface ChatRoomAgentOption {
  handle: string;
  name: string;
}

/**
 * Contract `@lore/chat` fills so `@lore/prompts` can post prompt replies into
 * rooms and list project bots without importing `@lore/chat` (#Q4900).
 */
export interface ChatRoomPoster {
  postPromptReply(
    input: ChatRoomPostReplyInput,
  ): Promise<ChatRoomPostReplyResult>;
  listAgents(projectId: number): Promise<ChatRoomAgentOption[]>;
}

/**
 * Core port connecting `@lore/prompts` to `@lore/chat` for posting prompt run
 * replies into rooms and continuing them in chat (#E202, #Q4900).
 */
export class ChatRoomPosts {
  protected poster?: ChatRoomPoster;

  public register(poster: ChatRoomPoster): void {
    if (this.poster) {
      throw new AlephaError("A chat room poster is already registered");
    }
    this.poster = poster;
  }

  public get available(): boolean {
    return this.poster !== undefined;
  }

  public async postPromptReply(
    input: ChatRoomPostReplyInput,
  ): Promise<ChatRoomPostReplyResult> {
    if (!this.poster) {
      return { posted: false, reason: "Chat is not available" };
    }
    return this.poster.postPromptReply(input);
  }

  public async listAgents(projectId: number): Promise<ChatRoomAgentOption[]> {
    return (await this.poster?.listAgents(projectId)) ?? [];
  }
}
