import { ProjectSecurityService } from "@lore/core/api";
import { $inject, Alepha } from "alepha";
import { RankService } from "alepha/api/organizations";
import { $repository } from "alepha/orm";

import { chatRoomMembers } from "../entities/chatRoomMembers.ts";
import type { ChatRoom } from "../entities/chatRooms.ts";
import { ChatJobRooms } from "./ChatJobRooms.ts";

/**
 * Who may see a room right now (#E161): the recipients of its frames, its
 * mentions and its notifications.
 *
 * - a private room: its members, if they still read chat in the project;
 * - an open room: every project member whose rank grants `chat:read`.
 *
 * Read from the database on every call, never cached: a member removed a
 * moment ago must not receive the next frame.
 */
export class ChatAudience {
  protected readonly alepha = $inject(Alepha);
  protected readonly security = $inject(ProjectSecurityService);
  protected readonly roomMembers = $repository(chatRoomMembers);

  public async of(room: ChatRoom): Promise<string[]> {
    if (ChatJobRooms.isJobRoom(room)) {
      return this.readersOf(room.projectId, "machine:read");
    }
    if (room.personalOf) {
      // A personal bot room is its member's, with Chat on or off (#Q5697).
      return (await this.canReadPermission(
        room.projectId,
        room.personalOf,
        "project:read",
      ))
        ? [room.personalOf]
        : [];
    }
    const readers = await this.readers(room.projectId);
    if (!room.private) {
      return readers;
    }
    const members = await this.roomMembers.findMany({
      where: { roomId: { eq: room.id } },
      columns: ["userId"],
    });
    const allowed = new Set(readers);
    return members.map((it) => it.userId).filter((id) => allowed.has(id));
  }

  /**
   * Batched room visibility check for one viewer (#Q5493): resolves
   * `readers(projectId)` once per distinct project and loads `chat_room_members`
   * in one `inArray` read for any private rooms.
   */
  public async readableRoomIds(
    rooms: ChatRoom[],
    userId: string,
  ): Promise<Set<string>> {
    const allowed = new Set<string>();
    if (rooms.length === 0) return allowed;

    const projectIds = [...new Set(rooms.map((room) => room.projectId))];
    const canReadChatProject = new Map<number, boolean>();
    const canReadBotProject = new Map<number, boolean>();
    const canReadMachineProject = new Map<number, boolean>();
    const hasJobRoom = rooms.some((room) => ChatJobRooms.isJobRoom(room));
    const hasPersonalRoom = rooms.some((room) => room.personalOf === userId);
    const hasChatRoom = rooms.some(
      (room) => !room.personalOf && !ChatJobRooms.isJobRoom(room),
    );
    for (const projectId of projectIds) {
      if (hasChatRoom) {
        canReadChatProject.set(
          projectId,
          await this.canReadPermission(projectId, userId, "chat:read"),
        );
      }
      if (hasPersonalRoom) {
        canReadBotProject.set(
          projectId,
          await this.canReadPermission(projectId, userId, "project:read"),
        );
      }
      if (hasJobRoom) {
        canReadMachineProject.set(
          projectId,
          await this.canReadPermission(projectId, userId, "machine:read"),
        );
      }
    }

    const privateRoomIds: string[] = [];
    for (const room of rooms) {
      if (ChatJobRooms.isJobRoom(room)) {
        if (canReadMachineProject.get(room.projectId)) allowed.add(room.id);
        continue;
      }
      if (room.personalOf) {
        // A personal bot room: its member's, Chat on or off (#Q5697).
        if (
          room.personalOf === userId &&
          canReadBotProject.get(room.projectId)
        ) {
          allowed.add(room.id);
        }
        continue;
      }
      if (!canReadChatProject.get(room.projectId)) continue;
      if (!room.private) {
        allowed.add(room.id);
        continue;
      }
      privateRoomIds.push(room.id);
    }

    if (privateRoomIds.length > 0) {
      const memberships = await this.roomMembers.findMany({
        where: {
          roomId: { inArray: privateRoomIds },
          userId: { eq: userId },
        },
        columns: ["roomId"],
      });
      for (const row of memberships) {
        allowed.add(row.roomId);
      }
    }
    return allowed;
  }

  /**
   * Single-member permission check (#Q5607, #Q5597): reads only the target
   * member's membership and rank instead of scanning every project member.
   */
  protected async canReadPermission(
    projectId: number,
    userId: string,
    permission: string,
  ): Promise<boolean> {
    const organizationId = await this.security.organizationIdOf(projectId);
    const membership = await this.security.members.findOne({
      where: {
        organizationId: { eq: organizationId },
        userId: { eq: userId },
      },
    });
    if (!membership) return false;
    const ranks = this.alepha.inject(RankService);
    const permissions =
      (await ranks.permissionsOf(
        organizationId,
        membership.rank ?? "member",
      )) ?? [];
    return ranks.grants(permissions, permission);
  }

  /**
   * Every member of the project whose rank grants `chat:read`: one read of
   * the membership rows, then one rank lookup per distinct rank.
   */
  public async readers(projectId: number): Promise<string[]> {
    return this.readersOf(projectId, "chat:read");
  }

  /**
   * Every member of the project whose rank grants `permission`: one read of
   * the membership rows, then one rank lookup per distinct rank (#Q5597).
   */
  public async readersOf(
    projectId: number,
    permission: string,
  ): Promise<string[]> {
    const organizationId = await this.security.organizationIdOf(projectId);
    const members = await this.security.members.findMany({
      where: { organizationId: { eq: organizationId } },
      columns: ["userId", "rank"],
    });
    const ranks = this.alepha.inject(RankService);
    const grants = new Map<string, boolean>();
    const readers: string[] = [];
    for (const member of members) {
      const rank = member.rank ?? "member";
      let reads = grants.get(rank);
      if (reads === undefined) {
        const permissions =
          (await ranks.permissionsOf(organizationId, rank)) ?? [];
        reads = ranks.grants(permissions, permission);
        grants.set(rank, reads);
      }
      if (reads) {
        readers.push(member.userId);
      }
    }
    return readers;
  }
}
