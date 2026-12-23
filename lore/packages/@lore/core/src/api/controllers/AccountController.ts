import { $inject, z } from "alepha";
import { $action, okSchema } from "alepha/server";

import { accountMoveResultSchema } from "../schemas/accountMoveResultSchema.ts";
import { accountResourceSchema } from "../schemas/accountResourceSchema.ts";
import {
  AGENT_ACCOUNT_AGENTS,
  AGENT_ACCOUNT_KIND_SPECS,
  type AgentAccountAgent,
  type AgentAccountKind,
} from "../schemas/agentRegistry.ts";
import { createAccountBodySchema } from "../schemas/createAccountBodySchema.ts";
import { rotateAccountBodySchema } from "../schemas/rotateAccountBodySchema.ts";
import { updateAccountBodySchema } from "../schemas/updateAccountBodySchema.ts";
import { $ownsProject } from "../security/$ownsProject.ts";
import { AccountService } from "../services/AccountService.ts";
import { AgentAccountService } from "../services/AgentAccountService.ts";

/**
 * A project's accounts (#E206, design folio #F1596): the external
 * providers' credentials it holds, each serving typed capabilities.
 * `account:read` lists them, `account:manage` changes them, `account:lend`
 * lends them; see `AccountService` for the both-sides rules.
 *
 * ⚠️ The secret is write-only: `createAccount` and `rotateAccount` take it,
 * and no route ever answers it. Neither has an MCP tool: a tool's arguments
 * pass through a model's context. `updateAccount` changes metadata only. An
 * account is named by its id or its name in the path.
 */
export class AccountController {
  protected readonly service = $inject(AccountService);
  protected readonly agentAccounts = $inject(AgentAccountService);

  /**
   * An agent provider's account (`claude`, `copilot`) is written through
   * `AgentAccountService` (#Q4961): its `agent_account.*` events, and the
   * project's host-agent default a default account replaces (#Q4914).
   */
  protected isAgent(provider: string): provider is AgentAccountAgent {
    return (AGENT_ACCOUNT_AGENTS as readonly string[]).includes(provider);
  }

  protected async resourceOf(projectId: number, ref: string) {
    const { account } = await this.service.find(projectId, ref);
    const [resource] = await this.service.toResources([account], projectId);
    return resource!;
  }

  protected async providerOf(projectId: number, ref: string) {
    return (await this.service.find(projectId, ref)).account.provider;
  }

  listAccounts = $action({
    use: [$ownsProject({ requires: "account:read", param: "projectId" })],
    method: "GET",
    path: "/projects/:projectId/accounts",
    schema: {
      params: z.object({ projectId: z.integer() }),
      query: z.object({
        provider: z.string().optional(),
        capability: z.string().optional(),
      }),
      response: z.object({ items: z.array(accountResourceSchema) }),
    },
    handler: async ({ params, query }) => ({
      items: await this.service.list(params.projectId, {
        ...(query.provider ? { provider: query.provider } : {}),
        ...(query.capability ? { capability: query.capability } : {}),
      }),
    }),
  });

  getAccount = $action({
    use: [$ownsProject({ requires: "account:read", param: "projectId" })],
    method: "GET",
    path: "/projects/:projectId/accounts/:account",
    schema: {
      params: z.object({ projectId: z.integer(), account: z.string() }),
      response: accountResourceSchema,
    },
    handler: async ({ params }) => {
      const { account } = await this.service.find(
        params.projectId,
        params.account,
      );
      const [resource] = await this.service.toResources(
        [account],
        params.projectId,
      );
      return resource!;
    },
  });

  createAccount = $action({
    use: [$ownsProject({ requires: "account:manage", param: "projectId" })],
    method: "POST",
    path: "/projects/:projectId/accounts",
    rules: {
      "request.slow-action": {
        limit: 5_000,
        reason:
          "proves the new credential against its provider over outbound HTTPS calls before it is saved",
      },
    },
    schema: {
      params: z.object({ projectId: z.integer() }),
      body: createAccountBodySchema,
      response: accountResourceSchema,
    },
    handler: async ({ params, body, user }) => {
      if (!this.isAgent(body.provider)) {
        return this.service.create(params.projectId, body, user!);
      }
      const agent = body.provider;
      const kind = (body.config?.kind ??
        Object.values(AGENT_ACCOUNT_KIND_SPECS).find(
          (spec) => spec.agent === agent,
        )?.kind) as AgentAccountKind;
      const created = await this.agentAccounts.create(
        params.projectId,
        { name: body.name, agent, kind, secret: body.secret ?? "" },
        user!,
      );
      return this.resourceOf(params.projectId, created.id);
    },
  });

  updateAccount = $action({
    use: [$ownsProject({ requires: "account:manage", param: "projectId" })],
    method: "PATCH",
    path: "/projects/:projectId/accounts/:account",
    rules: {
      "request.slow-action": {
        limit: 5_000,
        reason:
          "proves the credential against its provider again over outbound HTTPS calls when the config or the capabilities change",
      },
    },
    schema: {
      params: z.object({ projectId: z.integer(), account: z.string() }),
      body: updateAccountBodySchema,
      response: accountResourceSchema,
    },
    handler: async ({ params, body, user }) =>
      this.service.update(params.projectId, params.account, body, user!),
  });

  rotateAccount = $action({
    use: [$ownsProject({ requires: "account:manage", param: "projectId" })],
    method: "POST",
    path: "/projects/:projectId/accounts/:account/rotate",
    rules: {
      "request.slow-action": {
        limit: 5_000,
        reason:
          "proves the replacement credential against its provider over outbound HTTPS calls before it is saved",
      },
    },
    schema: {
      params: z.object({ projectId: z.integer(), account: z.string() }),
      body: rotateAccountBodySchema,
      response: accountResourceSchema,
    },
    handler: async ({ params, body, user }) =>
      this.service.rotate(params.projectId, params.account, body.secret, user!),
  });

  /**
   * Proves the credential against its provider again, from any project
   * holding it.
   */
  verifyAccount = $action({
    use: [$ownsProject({ requires: "account:manage", param: "projectId" })],
    method: "POST",
    path: "/projects/:projectId/accounts/:account/verify",
    rules: {
      "request.slow-action": {
        limit: 5_000,
        reason:
          "proves the credential against its provider again over outbound HTTPS calls",
      },
    },
    schema: {
      params: z.object({ projectId: z.integer(), account: z.string() }),
      response: accountResourceSchema,
    },
    handler: async ({ params }) =>
      this.service.verify(params.projectId, params.account),
  });

  revokeAccount = $action({
    use: [$ownsProject({ requires: "account:manage", param: "projectId" })],
    method: "POST",
    path: "/projects/:projectId/accounts/:account/revoke",
    schema: {
      params: z.object({ projectId: z.integer(), account: z.string() }),
      response: accountResourceSchema,
    },
    handler: async ({ params, user }) => {
      if (
        this.isAgent(await this.providerOf(params.projectId, params.account))
      ) {
        const revoked = await this.agentAccounts.revoke(
          params.projectId,
          params.account,
          user!,
        );
        return this.resourceOf(params.projectId, revoked.id);
      }
      return this.service.revoke(params.projectId, params.account, user!);
    },
  });

  deleteAccount = $action({
    use: [$ownsProject({ requires: "account:manage", param: "projectId" })],
    method: "DELETE",
    path: "/projects/:projectId/accounts/:account",
    schema: {
      params: z.object({ projectId: z.integer(), account: z.string() }),
      response: okSchema,
    },
    handler: async ({ params, user }) => {
      if (
        this.isAgent(await this.providerOf(params.projectId, params.account))
      ) {
        await this.agentAccounts.delete(
          params.projectId,
          params.account,
          user!,
        );
      } else {
        await this.service.delete(params.projectId, params.account, user!);
      }
      return { ok: true };
    },
  });

  /**
   * Makes an account, own or lent, the project's default for one
   * capability.
   */
  setDefaultAccount = $action({
    use: [$ownsProject({ requires: "account:manage", param: "projectId" })],
    method: "POST",
    path: "/projects/:projectId/accounts/:account/default",
    schema: {
      params: z.object({ projectId: z.integer(), account: z.string() }),
      body: z.object({ capability: z.string().min(1).max(32) }),
      response: accountResourceSchema,
    },
    handler: async ({ params, body }) => {
      if (body.capability === AgentAccountService.CAPABILITY) {
        const set = await this.agentAccounts.setDefault(
          params.projectId,
          params.account,
        );
        return this.resourceOf(params.projectId, set.id);
      }
      return this.service.setDefault(
        params.projectId,
        params.account,
        body.capability,
      );
    },
  });

  /**
   * Lends an account of this, its home, project to `projectId` of the body,
   * with all its capabilities or the ones listed. `account:lend` here and
   * there.
   */
  lendAccount = $action({
    use: [$ownsProject({ requires: "account:lend", param: "projectId" })],
    method: "POST",
    path: "/projects/:projectId/accounts/:account/loans",
    schema: {
      params: z.object({ projectId: z.integer(), account: z.string() }),
      body: z.object({
        projectId: z.integer(),
        capabilities: z.array(z.string().min(1).max(32)).optional(),
      }),
      response: accountResourceSchema,
    },
    handler: async ({ params, body, user }) =>
      this.service.lend(
        params.projectId,
        params.account,
        body.projectId,
        user!,
        body.capabilities,
      ),
  });

  /**
   * Ends a loan, from the home or from the borrower; the service asks
   * `account:lend` on either side.
   */
  unlendAccount = $action({
    use: [$ownsProject({ requires: "account:read", param: "projectId" })],
    method: "DELETE",
    path: "/projects/:projectId/accounts/:account/loans/:borrowerId",
    schema: {
      params: z.object({
        projectId: z.integer(),
        account: z.string(),
        borrowerId: z.integer(),
      }),
      response: okSchema,
    },
    handler: async ({ params, user }) => {
      const { account } = await this.service.find(
        params.projectId,
        params.account,
      );
      if (this.isAgent(account.provider)) {
        // Clears the borrower's agent default with the loan.
        await this.agentAccounts.unlend(account.id, params.borrowerId, user!);
      } else {
        await this.service.unlend(
          params.projectId,
          params.account,
          params.borrowerId,
          user!,
        );
      }
      return { ok: true };
    },
  });

  /**
   * Moves an account of this, its home, project to `projectId` of the body:
   * `account:manage` here and in the target.
   */
  moveAccount = $action({
    use: [$ownsProject({ requires: "account:manage", param: "projectId" })],
    method: "POST",
    path: "/projects/:projectId/accounts/:account/move",
    schema: {
      params: z.object({ projectId: z.integer(), account: z.string() }),
      body: z.object({ projectId: z.integer() }),
      response: accountMoveResultSchema,
    },
    handler: async ({ params, body, user }) => {
      if (
        !this.isAgent(await this.providerOf(params.projectId, params.account))
      ) {
        return this.service.move(
          params.projectId,
          params.account,
          body.projectId,
          user!,
        );
      }
      // Clears the old home's agent default with the move.
      const moved = await this.agentAccounts.move(
        params.projectId,
        params.account,
        body.projectId,
        user!,
      );
      return {
        account: await this.resourceOf(body.projectId, moved.account.id),
        from: moved.from,
        wasDefaultFor: moved.wasDefault ? [AgentAccountService.CAPABILITY] : [],
      };
    },
  });
}
