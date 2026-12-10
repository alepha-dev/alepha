import { CoreTestEntities, createTestProject } from "@lore/core/testing";
import { Alepha } from "alepha";
import { AlephaApiUsers, users } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity, type UserAccountToken } from "alepha/security";
import { AlephaServer } from "alepha/server";

import { bootLore } from "./bootLore.ts";

class UserRows {
  public readonly users = $repository(users);
}

/**
 * Boots the full Lore server (`api` + `mcp`) on an in-memory SQLite database
 * with a `signIn` helper, for integration specs that exercise chat rooms,
 * mentions, memory folios, and MCP tools without Alepha AI (#Q4899).
 */
export const bootChatApp = async (options?: {
  extra?: (alepha: Alepha) => void;
}) => {
  const alepha = Alepha.create({
    env: {
      LOG_LEVEL: "error",
      SERVER_PORT: 0,
      DATABASE_URL: ":memory:",
      APP_SECRET: "test-secret-for-boot-chat-app-0123456789abcdef",
    },
  });
  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  options?.extra?.(alepha);
  bootLore(alepha, ["api", "mcp"]);
  alepha.with(CoreTestEntities);
  const entities = alepha.inject(CoreTestEntities);
  const userRows = alepha.inject(UserRows);
  await alepha.start();

  const signIn = async (existingUserId?: string) => {
    const row = existingUserId
      ? await userRows.users.getById(existingUserId)
      : await userRows.users.create({
          roles: ["user"],
          email: `member-${Math.random().toString(36).slice(2, 10)}@example.app`,
        });
    const user: UserAccountToken = {
      id: row.id,
      email: row.email,
      name: row.username,
      roles: row.roles ?? ["user"],
    };
    return { id: row.id, user };
  };

  return { alepha, entities, signIn, createTestProject };
};
