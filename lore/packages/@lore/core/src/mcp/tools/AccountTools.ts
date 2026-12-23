import { $inject } from "alepha";
import { $tool } from "alepha/mcp";

import { AccountController } from "../../api/controllers/AccountController.ts";
import { accountMoveResultSchema } from "../../api/schemas/accountMoveResultSchema.ts";
import { accountResourceSchema } from "../../api/schemas/accountResourceSchema.ts";
import {
  accountDefaultParamsSchema,
  accountLendParamsSchema,
  accountListParamsSchema,
  accountListResultSchema,
  accountNameParamsSchema,
  accountOkSchema,
  accountOtherProjectParamsSchema,
  accountUpdateParamsSchema,
} from "../schemas/accountToolSchemas.ts";
import { ProjectTools } from "./ProjectTools.ts";

/**
 * A project's accounts over MCP (#Q4961, epic #E206): the Cloudflare,
 * Claude and Copilot credentials it deploys, routes and runs agents with,
 * the twins of `lore account ...`, by name.
 *
 * ⚠️ **No tool takes or returns a secret**, so there is no `account_create`
 * and no `account_rotate`: a token given to a tool lands in the agent's
 * transcript. Those two are `lore account create` and `rotate` in a
 * terminal, which read the secret without echo, or Settings > Accounts.
 * The CLI may do more than MCP, never the reverse.
 */
export class AccountTools {
  protected readonly projects = $inject(ProjectTools);
  protected readonly accounts = $inject(AccountController);

  protected async projectOf(params: {
    project?: number;
    project_name?: string;
  }): Promise<number> {
    return this.projects.resolveProjectId(params.project, params.project_name);
  }

  /**
   * The other project, by slug or id.
   */
  protected async otherOf(ref: string): Promise<number> {
    return /^\d+$/.test(ref)
      ? this.projects.resolveProjectId(Number(ref), undefined)
      : this.projects.resolveProjectId(undefined, ref);
  }

  account_list = $tool({
    title: "List accounts",
    description:
      "The project's accounts: its own and the ones lent to it, each with its provider (cloudflare, claude, copilot), the capabilities it serves here (agent, deploy, ingress), the last four characters of its secret, its status (active, invalid, inconclusive, revoked), which capabilities it is the default for, and where it is lent. No secret is ever returned. To add one, a member runs `lore account create` in a terminal or uses Settings > Accounts: there is no tool for it, since a secret given to a tool would land in the transcript.",
    annotations: { readOnlyHint: true },
    schema: {
      params: accountListParamsSchema,
      result: accountListResultSchema,
    },
    handler: async ({ params }) => {
      const { items } = await this.accounts.listAccounts({
        params: { projectId: await this.projectOf(params) },
        query: {
          ...(params.provider ? { provider: params.provider } : {}),
          ...(params.capability ? { capability: params.capability } : {}),
        },
      });
      return { accounts: items };
    },
  });

  account_get = $tool({
    title: "Read an account",
    description:
      "One account of the project, own or lent, by name or id: the same fields as account_list, never its secret.",
    annotations: { readOnlyHint: true },
    schema: {
      params: accountNameParamsSchema,
      result: accountResourceSchema,
    },
    handler: async ({ params }) =>
      this.accounts.getAccount({
        params: {
          projectId: await this.projectOf(params),
          account: params.name,
        },
      }),
  });

  account_update = $tool({
    title: "Update an account",
    description:
      "Rename an account of this project (not one lent to it), or change the capabilities it serves, among its provider's. Never its secret: that is `lore account rotate` in a terminal. Prompts that store the old name stop finding it. Needs account:manage.",
    annotations: { readOnlyHint: false, destructiveHint: false },
    rules: {
      "request.slow-action": {
        limit: 5_000,
        reason:
          "proves the credential against its provider again over outbound HTTPS calls when the capabilities change",
      },
    },
    schema: {
      params: accountUpdateParamsSchema,
      result: accountResourceSchema,
    },
    handler: async ({ params }) =>
      this.accounts.updateAccount({
        params: {
          projectId: await this.projectOf(params),
          account: params.name,
        },
        body: {
          ...(params.new_name ? { name: params.new_name } : {}),
          ...(params.capabilities ? { capabilities: params.capabilities } : {}),
        },
      }),
  });

  account_verify = $tool({
    title: "Verify an account",
    description:
      "Ask the provider whether an account of this project still works, and record the answer as its status: active, invalid (the provider refused it) or inconclusive (the provider could not be reached). Needs account:manage.",
    annotations: { readOnlyHint: false, destructiveHint: false },
    rules: {
      "request.slow-action": {
        limit: 5_000,
        reason:
          "proves the credential against its provider again over outbound HTTPS calls",
      },
    },
    schema: {
      params: accountNameParamsSchema,
      result: accountResourceSchema,
    },
    handler: async ({ params }) =>
      this.accounts.verifyAccount({
        params: {
          projectId: await this.projectOf(params),
          account: params.name,
        },
      }),
  });

  account_default = $tool({
    title: "Set an account as a default",
    description:
      "Make an account, own or lent, the project's default for agent or ingress: what a run that names no account uses. Deploy takes no default: a copy names its account. The previous default for that capability stops being one. A host-signed-in agent as the agent default is `lore agent default <agent>`. Needs account:manage.",
    annotations: { readOnlyHint: false, destructiveHint: false },
    schema: {
      params: accountDefaultParamsSchema,
      result: accountResourceSchema,
    },
    handler: async ({ params }) =>
      this.accounts.setDefaultAccount({
        params: {
          projectId: await this.projectOf(params),
          account: params.name,
        },
        body: { capability: params.capability },
      }),
  });

  account_lend = $tool({
    title: "Lend an account",
    description:
      "Lend an account of this project to another one, for all its capabilities or only some: the borrower's runs and deploys may then use it, never read its secret. Needs account:lend in both projects.",
    annotations: { readOnlyHint: false, destructiveHint: false },
    schema: {
      params: accountLendParamsSchema,
      result: accountResourceSchema,
    },
    handler: async ({ params }) =>
      this.accounts.lendAccount({
        params: {
          projectId: await this.projectOf(params),
          account: params.name,
        },
        body: {
          projectId: await this.otherOf(params.to),
          ...(params.capabilities ? { capabilities: params.capabilities } : {}),
        },
      }),
  });

  account_unlend = $tool({
    title: "End an account's loan",
    description:
      "End a loan of an account, from its home project or from the borrower. Needs account:lend in either one.",
    annotations: { readOnlyHint: false, destructiveHint: true },
    schema: {
      params: accountOtherProjectParamsSchema,
      result: accountOkSchema,
    },
    handler: async ({ params }) =>
      this.accounts.unlendAccount({
        params: {
          projectId: await this.projectOf(params),
          account: params.name,
          borrowerId: await this.otherOf(params.to),
        },
      }),
  });

  account_move = $tool({
    title: "Move an account",
    description:
      "Give an account of this project another home project: same secret, id and loans, and the new home's members manage it. Refused if the new home already has an account of that name. The answer says which capabilities it was the default for in the project it leaves. Needs account:manage in both projects.",
    annotations: { readOnlyHint: false, destructiveHint: false },
    schema: {
      params: accountOtherProjectParamsSchema,
      result: accountMoveResultSchema,
    },
    handler: async ({ params }) =>
      this.accounts.moveAccount({
        params: {
          projectId: await this.projectOf(params),
          account: params.name,
        },
        body: { projectId: await this.otherOf(params.to) },
      }),
  });

  account_revoke = $tool({
    title: "Revoke an account",
    description:
      "Revoke an account of this project: kept as a record, never usable again, and the runs and deploys that would use it fail. Revoke the token at its provider too. Needs account:manage.",
    annotations: { readOnlyHint: false, destructiveHint: true },
    schema: {
      params: accountNameParamsSchema,
      result: accountResourceSchema,
    },
    handler: async ({ params }) =>
      this.accounts.revokeAccount({
        params: {
          projectId: await this.projectOf(params),
          account: params.name,
        },
      }),
  });

  account_delete = $tool({
    title: "Delete an account",
    description:
      "Delete an account of this project and its loans. Refused while an app instance or a host still uses it: point those elsewhere first. Needs account:manage.",
    annotations: { readOnlyHint: false, destructiveHint: true },
    schema: {
      params: accountNameParamsSchema,
      result: accountOkSchema,
    },
    handler: async ({ params }) =>
      this.accounts.deleteAccount({
        params: {
          projectId: await this.projectOf(params),
          account: params.name,
        },
      }),
  });
}
