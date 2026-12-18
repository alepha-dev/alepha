import { ProjectSecurityService } from "@lore/core/api";
import { $inject, Alepha } from "alepha";
import { RankService } from "alepha/api/organizations";
import { $repository } from "alepha/orm";

import { chatRoomMembers } from "../entities/chatRoomMembers.ts";
import type { ChatRoom } from "../entities/chatRooms.ts";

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
    if (room.personalOf) {
      return (await this.canReadChat(room.projectId, room.personalOf))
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
    const canReadProject = new Map<number, boolean>();
    for (const projectId of projectIds) {
      canReadProject.set(projectId, await this.canReadChat(projectId, userId));
    }

    const privateRoomIds: string[] = [];
    for (const room of rooms) {
      if (!canReadProject.get(room.projectId)) continue;
      if (room.personalOf) {
        if (room.personalOf === userId) allowed.add(room.id);
        continue;
      }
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
   * Single-member `chat:read` check (#Q5607): reads only the target member's
   * membership and rank instead of scanning every project member and rank.
   */
  protected async canReadChat(
    projectId: number,
    userId: string,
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
    return ranks.grants(permissions, "chat:read");
  }

  /**
   * Every member of the project whose rank grants `chat:read`: one read of
   * the membership rows, then one rank lookup per distinct rank.
   */
  public async readers(projectId: number): Promise<string[]> {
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
        reads = ranks.grants(permissions, "chat:read");
        grants.set(rank, reads);
      }
      if (reads) {
        readers.push(member.userId);
      }
    }
    return readers;
  }
}
