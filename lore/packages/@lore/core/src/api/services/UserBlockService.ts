import { $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $repository, DbConflictError } from "alepha/orm";
import { BadRequestError, NotFoundError } from "alepha/server";

import { userBlocks } from "../entities/userBlocks.ts";
import { users } from "../entities/users.ts";
import type { BlockedUser } from "../schemas/blockedUserSchema.ts";
import { ProjectSecurityService } from "./ProjectSecurityService.ts";

/**
 * Who blocked whom (#Q6166). Direct messages and mentions ask it before they
 * reach a person; nothing else in Lore does.
 */
export class UserBlockService {
  protected readonly blocks = $repository(userBlocks);
  protected readonly users = $repository(users);
  protected readonly security = $inject(ProjectSecurityService);
  protected readonly dateTime = $inject(DateTimeProvider);

  /**
   * The people `userId` blocked, the latest first.
   */
  public async list(userId: string): Promise<BlockedUser[]> {
    const rows = await this.blocks.findMany({
      where: { blockerId: { eq: userId } },
      orderBy: { column: "createdAt", direction: "desc" },
    });
    if (rows.length === 0) return [];
    const people = new Map(
      (
        await this.users.findMany({
          where: { id: { inArray: rows.map((it) => it.blockedId) } },
        })
      ).map((it) => [it.id, it]),
    );
    return rows.flatMap((row) => {
      const person = people.get(row.blockedId);
      if (!person) return [];
      return [
        {
          id: person.id,
          username: person.username,
          firstName: person.firstName,
          lastName: person.lastName,
          picture: person.picture,
          blockedAt: this.dateTime.of(row.createdAt).toISOString(),
        },
      ];
    });
  }

  /**
   * Blocks somebody `userId` shares a project with. Anybody else is a 404, so
   * the list never turns an id into a name. A repeat changes nothing.
   */
  public async block(userId: string, blockedId: string): Promise<void> {
    if (userId === blockedId) {
      throw new BadRequestError("You cannot block yourself");
    }
    if (await this.hasBlocked(userId, blockedId)) return;
    if (!(await this.shareProject(userId, blockedId))) {
      throw new NotFoundError("Person not found");
    }
    try {
      await this.blocks.create({ blockerId: userId, blockedId });
    } catch (error) {
      // Two clicks at once: the other one wrote it.
      if (error instanceof DbConflictError) return;
      throw error;
    }
  }

  public async unblock(userId: string, blockedId: string): Promise<void> {
    await this.blocks.deleteMany({
      blockerId: { eq: userId },
      blockedId: { eq: blockedId },
    });
  }

  public async hasBlocked(
    blockerId: string,
    blockedId: string,
  ): Promise<boolean> {
    return !!(await this.blocks.findOne({
      where: { blockerId: { eq: blockerId }, blockedId: { eq: blockedId } },
    }));
  }

  /**
   * Which of two people blocked the other: neither, one or both.
   */
  public async between(a: string, b: string): Promise<Set<string>> {
    const rows = await this.blocks.findMany({
      where: {
        blockerId: { inArray: [a, b] },
        blockedId: { inArray: [a, b] },
      },
    });
    return new Set(rows.map((it) => it.blockerId));
  }

  /**
   * Those of `userIds` who blocked `authorId`: whom nothing they write may
   * notify.
   */
  public async blockersOf(
    authorId: string,
    userIds: string[],
  ): Promise<Set<string>> {
    if (userIds.length === 0) return new Set();
    const rows = await this.blocks.findMany({
      where: {
        blockedId: { eq: authorId },
        blockerId: { inArray: userIds },
      },
    });
    return new Set(rows.map((it) => it.blockerId));
  }

  protected async shareProject(a: string, b: string): Promise<boolean> {
    const mine = await this.security.members.findMany({
      where: { userId: { eq: a } },
    });
    if (mine.length === 0) return false;
    return !!(await this.security.members.findOne({
      where: {
        userId: { eq: b },
        organizationId: { inArray: mine.map((it) => it.organizationId) },
      },
    }));
  }
}
