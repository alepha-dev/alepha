import { AlephaError } from "alepha";

/**
 * One chat-enabled project prompt exposed as a skill in a chat session's
 * first-message preamble (#E202, #Q4901).
 */
export interface ChatSkillSummary {
  name: string;
  title: string;
  description: string;
  args: Array<{ name: string; type: string }>;
  /**
   * The bot whose job runs it, by handle (#Q6624): a prompt that writes code
   * or that a job-mode bot runs. A chat bot starts it as a session of its
   * own. Absent: a skill the chat bot follows itself.
   */
  jobBot?: string;
}

/**
 * Reader contract `@lore/prompts` fills so `@lore/chat` can list chat-enabled
 * project prompts in the chat preamble without importing `@lore/prompts`
 * (#Q4901).
 */
export interface ChatSkillReader {
  listChatSkills(projectId: number): Promise<ChatSkillSummary[]>;
}

/**
 * Core port connecting `@lore/chat` to `@lore/prompts` for listing chat-enabled
 * project prompts as skills (#E202, #Q4901).
 */
export class ChatSkillDirectory {
  protected reader?: ChatSkillReader;

  public register(reader: ChatSkillReader): void {
    if (this.reader) {
      throw new AlephaError(
        "A chat skill directory reader is already registered",
      );
    }
    this.reader = reader;
  }

  public get available(): boolean {
    return this.reader !== undefined;
  }

  public async list(projectId: number): Promise<ChatSkillSummary[]> {
    return (await this.reader?.listChatSkills(projectId)) ?? [];
  }
}
