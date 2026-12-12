import { $inject, z } from "alepha";
import { $action, okSchema } from "alepha/server";

import { agentAccountMoveResultSchema } from "../schemas/agentAccountMoveResultSchema.ts";
import {
  agentAccountResourceSchema,
  createAgentAccountBodySchema,
} from "../schemas/agentAccountResourceSchema.ts";
import { $ownsProject } from "../security/$ownsProject.ts";
import { AgentAccountService } from "../services/AgentAccountService.ts";

/**
 * A project's agent accounts (#Q4635, epic #E187): what its jobs sign an
 * agent CLI in with on an Agent host. `agent_account:read` lists them,
 * `agent_account:manage` changes them; see `AgentAccountService` for who may
 * lend.
 *
 * ⚠️ The secret is write-only: `createAgentAccount` takes it, and no route,
 * this one included, ever answers it. An account is named by its id or its
 * name in the path, so the CLI and the MCP tools need only the name.
 */
export class ProjectAgentAccountController {
  protected readonly service = $inject(AgentAccountService);

  listAgentAccounts = $action({
    use: [$ownsProject({ requires: "agent_account:read", param: "projectId" })],
    method: "GET",
    path: "/projects/:projectId/agent-accounts",
    schema: {
      params: z.object({ projectId: z.integer() }),
      response: z.object({
        items: z.array(agentAccountResourceSchema),
        /**
         * The host-signed-in agent the project defaults to (#Q4914),
         * `<Agent> (host)`; absent when an account is its default.
         */
        defaultAgent: z.string().optional(),
      }),
    },
    handler: async ({ params }) => {
      const defaultAgent = await this.service.defaultAgentOf(params.projectId);
      return {
        items: await this.service.list(params.projectId),
        ...(defaultAgent ? { defaultAgent } : {}),
      };
    },
  });

  createAgentAccount = $action({
    use: [
      $ownsProject({ requires: "agent_account:manage", param: "projectId" }),
    ],
    method: "POST",
    path: "/projects/:projectId/agent-accounts",
    schema: {
      params: z.object({ projectId: z.integer() }),
      body: createAgentAccountBodySchema,
      response: agentAccountResourceSchema,
    },
    handler: async ({ params, body, user }) =>
      this.service.create(params.projectId, body, user!),
  });

  renameAgentAccount = $action({
    use: [
      $ownsProject({ requires: "agent_account:manage", param: "projectId" }),
    ],
    method: "PATCH",
    path: "/projects/:projectId/agent-accounts/:account",
    schema: {
      params: z.object({ projectId: z.integer(), account: z.string() }),
      body: z.object({ name: z.string().trim().min(1).max(64) }),
      response: agentAccountResourceSchema,
    },
    handler: async ({ params, body, user }) =>
      this.service.rename(params.projectId, params.account, body.name, user!),
  });

  revokeAgentAccount = $action({
    use: [
      $ownsProject({ requires: "agent_account:manage", param: "projectId" }),
    ],
    method: "POST",
    path: "/projects/:projectId/agent-accounts/:account/revoke",
    schema: {
      params: z.object({ projectId: z.integer(), account: z.string() }),
      response: agentAccountResourceSchema,
    },
    handler: async ({ params, user }) =>
      this.service.revoke(params.projectId, params.account, user!),
  });

  /**
   * Makes an account, own or lent, the project's default (#Q4636).
   */
  setDefaultAgentAccount = $action({
    use: [
      $ownsProject({ requires: "agent_account:manage", param: "projectId" }),
    ],
    method: "POST",
    path: "/projects/:projectId/agent-accounts/:account/default",
    schema: {
      params: z.object({ projectId: z.integer(), account: z.string() }),
      response: agentAccountResourceSchema,
    },
    handler: async ({ params }) =>
      this.service.setDefault(params.projectId, params.account),
  });

  /**
   * Makes a host-signed-in agent, `<Agent> (host)`, the project's default
   * (#Q4914), in place of any default account: runs that name neither an
   * account nor an agent take it on their Agent host's own sign-in.
   * `setDefaultAgentAccount` switches back to an account.
   */
  setDefaultHostAgent = $action({
    use: [
      $ownsProject({ requires: "agent_account:manage", param: "projectId" }),
    ],
    method: "POST",
    path: "/projects/:projectId/agent-default",
    schema: {
      params: z.object({ projectId: z.integer() }),
      body: z.object({ agent: z.string().min(1).max(32) }),
      response: z.object({ defaultAgent: z.string() }),
    },
    handler: async ({ params, body }) => ({
      defaultAgent: await this.service.setDefaultAgent(
        params.projectId,
        body.agent,
      ),
    }),
  });

  deleteAgentAccount = $action({
    use: [
      $ownsProject({ requires: "agent_account:manage", param: "projectId" }),
    ],
    method: "DELETE",
    path: "/projects/:projectId/agent-accounts/:account",
    schema: {
      params: z.object({ projectId: z.integer(), account: z.string() }),
      response: okSchema,
    },
    handler: async ({ params, user }) => {
      await this.service.delete(params.projectId, params.account, user!);
      return { ok: true };
    },
  });

  /**
   * Lends an account of this, its home, project to `projectId` of the body.
   */
  lendAgentAccount = $action({
    use: [
      $ownsProject({ requires: "agent_account:manage", param: "projectId" }),
    ],
    method: "POST",
    path: "/projects/:projectId/agent-accounts/:account/loans",
    schema: {
      params: z.object({ projectId: z.integer(), account: z.string() }),
      body: z.object({ projectId: z.integer() }),
      response: agentAccountResourceSchema,
    },
    handler: async ({ params, body, user }) =>
      this.service.lend(
        params.projectId,
        params.account,
        body.projectId,
        user!,
      ),
  });

  /**
   * Moves an account of this, its home, project to `projectId` of the body
   * (#Q4672), as `moveHost` moves a host: `agent_account:manage` here and in
   * the target, loans kept, a name clash refused.
   */
  moveAgentAccount = $action({
    use: [
      $ownsProject({ requires: "agent_account:manage", param: "projectId" }),
    ],
    method: "POST",
    path: "/projects/:projectId/agent-accounts/:account/move",
    schema: {
      params: z.object({ projectId: z.integer(), account: z.string() }),
      body: z.object({ projectId: z.integer() }),
      response: agentAccountMoveResultSchema,
    },
    handler: async ({ params, body, user }) =>
      this.service.move(
        params.projectId,
        params.account,
        body.projectId,
        user!,
      ),
  });

  /**
   * Ends a loan, from the home (`projectId` the home, `borrowerId` the
   * borrower) or from the borrower (both the borrower). The service asks
   * `agent_account:manage` on either side.
   */
  unlendAgentAccount = $action({
    use: [$ownsProject({ requires: "agent_account:read", param: "projectId" })],
    method: "DELETE",
    path: "/projects/:projectId/agent-accounts/:account/loans/:borrowerId",
    schema: {
      params: z.object({
        projectId: z.integer(),
        account: z.string(),
        borrowerId: z.integer(),
      }),
      response: okSchema,
    },
    handler: async ({ params, user }) => {
      const account = await this.service.find(params.projectId, params.account);
      await this.service.unlend(account.id, params.borrowerId, user!);
      return { ok: true };
    },
  });
}
