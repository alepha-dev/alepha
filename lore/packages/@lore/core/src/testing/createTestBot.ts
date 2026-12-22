import type { Alepha } from "alepha";
import { currentUserAtom, type UserAccountToken } from "alepha/security";

import { CoreTestEntities } from "./entities.ts";

/**
 * A bot at work in a spec (#E251): a running job of the project, started by
 * a member, and the caller its key makes. `run` is a request of that key,
 * as an MCP call or the CLI makes one: what is written in it is signed.
 */
export const createTestBot = async (
  alepha: Alepha,
  options: {
    projectId: number;
    /**
     * The member the job works for.
     */
    userId: string;
    /**
     * A built-in's handle, or `chatAgentId` for a project bot. Neither: a
     * key no bot holds, a CI job's.
     */
    bot?: string;
    chatAgentId?: string;
  },
): Promise<TestBot> => {
  const repos = CoreTestEntities.of(alepha);
  const job = await repos.hostJobs.create({
    projectId: options.projectId,
    kind: "agent",
    status: "running",
    queuedAt: "2026-12-21T10:00:00.000Z",
    startedBy: options.userId,
    input: { timeoutSeconds: 600 },
  });
  const apiKeyId = crypto.randomUUID();
  await repos.jobKeys.create({
    apiKeyId,
    jobId: job.id,
    projectId: options.projectId,
    userId: options.userId,
    expiresAt: "2099-01-01T00:00:00.000Z",
    ...(options.bot ? { bot: options.bot } : {}),
    ...(options.chatAgentId ? { chatAgentId: options.chatAgentId } : {}),
  });
  const user = {
    id: options.userId,
    roles: ["user"],
    credential: { type: "api-key", id: apiKeyId },
  } as UserAccountToken;
  return {
    user,
    jobId: job.id,
    run: (fn) =>
      alepha.context.run(
        () => {
          alepha.store.set(currentUserAtom, user);
          return fn();
        },
        { "alepha.http.request": { user, headers: {} } },
      ),
  };
};

export interface TestBot {
  user: UserAccountToken;
  jobId: string;
  run<R>(fn: () => R): R;
}
