import {
  PushProvider,
  type PushSendOptions,
  type PushSendResult,
  PushTokenInvalidError,
} from "./PushProvider.ts";

export interface MemoryPushRecord extends PushSendOptions {
  messageId: string;
}

/**
 * In-memory push provider for tests and local development without FCM
 * credentials.
 */
export class MemoryPushProvider extends PushProvider {
  public readonly records: MemoryPushRecord[] = [];
  public readonly invalidTokens = new Set<string>();
  protected seq = 0;

  public async send(options: PushSendOptions): Promise<PushSendResult> {
    if (this.invalidTokens.has(options.token)) {
      throw new PushTokenInvalidError(
        `Token "${options.token}" marked invalid in MemoryPushProvider`,
      );
    }

    const messageId = `memory-push-${++this.seq}`;
    this.records.push({ ...options, messageId });
    return { messageId };
  }

  public clear(): void {
    this.records.length = 0;
    this.invalidTokens.clear();
    this.seq = 0;
  }
}
