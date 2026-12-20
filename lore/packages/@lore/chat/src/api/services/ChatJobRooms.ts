import type { ChatRoom } from "../entities/chatRooms.ts";

/**
 * Tells a project-shared job session room from every other room (#E236,
 * #E240), with no read: it is the room a job-mode bot (`job` or any other
 * registered on `BuiltinBotRegistry`) owns, `chat_rooms.agent` naming the
 * bot.
 *
 * Decided by `hostJobId`, not by `agent`: `JobSessionService` is the only
 * writer of `hostJobId`, sets it when it creates the room and moves it to
 * the latest job on a resume, and never on a personal or Chat room. So every
 * job room, `agent = 'job'` ones from before #E240 included, carries it,
 * whichever bot owns it, and an unregistered bot's old room stays one.
 */
export class ChatJobRooms {
  public static isJobRoom(
    room: Pick<ChatRoom, "personalOf" | "hostJobId">,
  ): boolean {
    return !room.personalOf && !!room.hostJobId;
  }
}
