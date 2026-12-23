import { $inject, z } from "alepha";
import { $secure } from "alepha/security";
import { $action, okSchema } from "alepha/server";

import { blockedUserSchema } from "../schemas/blockedUserSchema.ts";
import { UserBlockService } from "../services/UserBlockService.ts";

/**
 * The people the caller blocked (#Q6166).
 *
 * Behind a bare `$secure()`, as the dock: the session decides whose list it
 * is. The writes refuse a machine credential (`sessionOnly`), as every
 * non-GET under `/users/me` does: whom to block is a person's decision.
 */
export class UserBlockController {
  protected readonly blocks = $inject(UserBlockService);

  listBlockedUsers = $action({
    method: "GET",
    path: "/users/me/blocks",
    use: [$secure()],
    description: "List the people the caller blocked, the latest first",
    schema: {
      response: z.object({ items: z.array(blockedUserSchema) }),
    },
    handler: async ({ user }) => ({ items: await this.blocks.list(user.id) }),
  });

  blockUser = $action({
    method: "POST",
    path: "/users/me/blocks/:userId",
    use: [$secure({ sessionOnly: true })],
    description:
      "Block a person the caller shares a project with: no direct message from them, and their mentions notify the caller no more. They are not told.",
    schema: {
      params: z.object({ userId: z.uuid() }),
      response: okSchema,
    },
    handler: async ({ params, user }) => {
      await this.blocks.block(user.id, params.userId);
      return { ok: true };
    },
  });

  unblockUser = $action({
    method: "DELETE",
    path: "/users/me/blocks/:userId",
    use: [$secure({ sessionOnly: true })],
    description: "Unblock a person",
    schema: {
      params: z.object({ userId: z.uuid() }),
      response: okSchema,
    },
    handler: async ({ params, user }) => {
      await this.blocks.unblock(user.id, params.userId);
      return { ok: true };
    },
  });
}
