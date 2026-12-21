import {
  type ChatCredentialSink,
  CredentialSealService,
  JobKeyService,
} from "@lore/core/api";
import { $inject } from "alepha";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";

import { chatCredentials } from "../entities/chatCredentials.ts";
import { chatSessions } from "../entities/chatSessions.ts";
import { CredentialMask } from "./CredentialMask.ts";

/**
 * The credentials the MCP tools answered to a room's bots (#Q5896), and the
 * mask that hides them in what the room stores.
 *
 * Registers as `JobKeyService`'s `ChatCredentialSink`: a tool that answers a
 * credential hands it over before its answer leaves, so it is known before
 * the bot can write it anywhere.
 */
export class ChatCredentials implements ChatCredentialSink {
  /**
   * Rooms whose credentials are kept in memory when they cannot be sealed.
   */
  public static readonly MAX_UNSEALED_ROOMS = 100;

  protected readonly log = $logger();
  protected readonly rows = $repository(chatCredentials);
  protected readonly sessions = $repository(chatSessions);
  protected readonly seal = $inject(CredentialSealService);
  protected readonly keys = $inject(JobKeyService);

  /**
   * What an instance on the built-in default `APP_SECRET` (a development
   * one) cannot seal, by room.
   */
  protected readonly unsealed = new Map<string, string[]>();

  constructor() {
    this.keys.registerChatCredentialSink(this);
  }

  public async hold(sessionId: string, values: string[]): Promise<void> {
    const roomId = await this.roomOf(sessionId);
    if (!roomId || values.length === 0) return;
    // The same one is answered again and again: an instance's password, on
    // each read of it.
    const held = await this.maskOf(roomId);
    for (const value of new Set(values)) {
      if (held.text(value) !== value) continue;
      let sealed: string;
      try {
        sealed = await this.seal.seal(
          value,
          CredentialSealService.CHAT_PURPOSE,
        );
      } catch (error) {
        this.log.warn("A chat's credential could not be sealed", { error });
        this.keepUnsealed(roomId, value);
        continue;
      }
      await this.rows.create({ roomId, sealed });
    }
  }

  /**
   * The mask of every credential answered in a room.
   */
  public async maskOf(roomId: string): Promise<CredentialMask> {
    const rows = await this.rows.findMany({
      where: { roomId: { eq: roomId } },
      columns: ["sealed"],
    });
    const values = [...(this.unsealed.get(roomId) ?? [])];
    for (const row of rows) {
      try {
        values.push(
          await this.seal.open(row.sealed, CredentialSealService.CHAT_PURPOSE),
        );
      } catch (error) {
        // `APP_SECRET` was rotated: the others are still hidden.
        this.log.warn("A chat's credential could not be opened", { error });
      }
    }
    return new CredentialMask(values);
  }

  /**
   * Whether a tool ever answered a credential in the room.
   */
  public async heldIn(roomId: string): Promise<boolean> {
    if (this.unsealed.has(roomId)) return true;
    return (await this.rows.count({ roomId: { eq: roomId } })) > 0;
  }

  /**
   * The mask of the room whose bot is making the current MCP call, or
   * undefined outside a chat's call.
   */
  public async maskOfCall(): Promise<CredentialMask | undefined> {
    const call = this.keys.chatCall();
    const roomId = call && (await this.roomOf(call.sessionId));
    return roomId ? this.maskOf(roomId) : undefined;
  }

  protected async roomOf(sessionId: string): Promise<string | undefined> {
    const session = await this.sessions.findOne({
      where: { sessionId: { eq: sessionId } },
    });
    return session?.roomId;
  }

  protected keepUnsealed(roomId: string, value: string): void {
    const held = this.unsealed.get(roomId) ?? [];
    this.unsealed.delete(roomId);
    while (this.unsealed.size >= ChatCredentials.MAX_UNSEALED_ROOMS) {
      const oldest = this.unsealed.keys().next().value;
      if (oldest === undefined) break;
      this.unsealed.delete(oldest);
    }
    this.unsealed.set(roomId, [...held, value]);
  }
}
