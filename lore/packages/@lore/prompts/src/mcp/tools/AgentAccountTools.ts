import { ProjectAgentAccountController } from "@lore/core/api";
import { ProjectTools } from "@lore/core/mcp";
import { $inject } from "alepha";
import { $tool } from "alepha/mcp";
import { BadRequestError } from "alepha/server";

import {
  agentAccountLendParamsSchema,
  agentAccountListParamsSchema,
  agentAccountListResultSchema,
  agentAccountMoveParamsSchema,
  agentAccountMoveResultSchema,
  agentAccountNameParamsSchema,
  agentAccountOkSchema,
  agentAccountRenameParamsSchema,
  agentAccountResultSchema,
  agentAccountSetDefaultParamsSchema,
  agentAccountSetDefaultResultSchema,
} from "../schemas/agentAccountSchemas.ts";

/**
 * The project's agent accounts over MCP (#Q4638), the twins of `lore agent
 * account ...`, by name only. Deprecated since #Q4961: they act on the
 * same rows as the `account_*` tools, filtered to the agent providers, and
 * #E207 removes them.
 *
 * ⚠️ **No tool takes or returns a secret**, so there is no create tool: a
 * token passed as a tool argument would land in the agent's transcript. An
 * account is added with `lore agent account add <name> --claude` (or
 * `--api-key`) in a terminal, which reads the secret without echo; the
 * descriptions say so.
 */
export class AgentAccountTools {
  protected readonly projects = $inject(ProjectTools);
  protected readonly accounts = $inject(ProjectAgentAccountController);

  protected async projectOf(params: {
    project?: number;
    project_name?: string;
  }): Promise<number> {
    return this.projects.resolveProjectId(params.project, params.project_name);
  }

  agent_account_list = $tool({
    title: "List agent accounts",
    description:
      "Deprecated: use the account_* tools, which this one will give way to. The agent accounts the project's jobs sign an agent CLI in with on its Agent hosts: its own and the ones lent to it, each with its name, agent, kind (a Claude subscription token or an Anthropic API key), the last four characters of its secret, whether it is the project's default, revoked, when it was last used and where it is lent. No secret is ever returned. To add one, the member runs `lore agent account add <name> --claude` (or `--api-key`) in a terminal: there is no tool for it, since a secret given to a tool would land in the transcript.",
    annotations: { readOnlyHint: true },
    schema: {
      params: agentAccountListParamsSchema,
      result: agentAccountListResultSchema,
    },
    handler: async ({ params }) => {
      const { items, defaultAgent } = await this.accounts.listAgentAccounts({
        params: { projectId: await this.projectOf(params) },
      });
      return { accounts: items, ...(defaultAgent ? { defaultAgent } : {}) };
    },
  });

  agent_account_set_default = $tool({
    title: "Set the default agent account",
    description:
      "Deprecated: use the account_* tools, which this one will give way to. Make an agent account, own or lent, the project's default (`name`): what a run that names none signs in with. Or, with `agent` (claude, copilot, antigravity) instead, make that agent on the Agent host's own sign-in, `<Agent> (host)`, the default: runs that name neither an account nor an agent run it with no project account, and no account is the default until one is set again by `name`. Exactly one of the two. Needs agent_account:manage.",
    annotations: { readOnlyHint: false, destructiveHint: false },
    schema: {
      params: agentAccountSetDefaultParamsSchema,
      result: agentAccountSetDefaultResultSchema,
    },
    handler: async ({ params }) => {
      if (Boolean(params.name) === Boolean(params.agent)) {
        throw new BadRequestError(
          "Name either an agent account (`name`) or a host agent (`agent`), exactly one",
        );
      }
      const projectId = await this.projectOf(params);
      if (params.agent) {
        return this.accounts.setDefaultHostAgent({
          params: { projectId },
          body: { agent: params.agent },
        });
      }
      return this.accounts.setDefaultAgentAccount({
        params: { projectId, account: params.name! },
      });
    },
  });

  agent_account_rename = $tool({
    title: "Rename an agent account",
    description:
      "Deprecated: use the account_* tools, which this one will give way to. Rename an agent account of this project (not one lent to it). Prompts that store the old name stop finding it. Needs agent_account:manage.",
    annotations: { readOnlyHint: false, destructiveHint: false },
    schema: {
      params: agentAccountRenameParamsSchema,
      result: agentAccountResultSchema,
    },
    handler: async ({ params }) =>
      this.accounts.renameAgentAccount({
        params: {
          projectId: await this.projectOf(params),
          account: params.name,
        },
        body: { name: params.new_name },
      }),
  });

  agent_account_lend = $tool({
    title: "Lend an agent account",
    description:
      "Deprecated: use the account_* tools, which this one will give way to. Lend an agent account of this project to another one: the borrower's jobs then run with its token, on hosts the borrower trusts. Needs agent_account:manage in both projects.",
    annotations: { readOnlyHint: false, destructiveHint: false },
    schema: {
      params: agentAccountLendParamsSchema,
      result: agentAccountResultSchema,
    },
    handler: async ({ params }) =>
      this.accounts.lendAgentAccount({
        params: {
          projectId: await this.projectOf(params),
          account: params.name,
        },
        body: { projectId: await this.borrowerOf(params.to) },
      }),
  });

  agent_account_unlend = $tool({
    title: "End an agent account's loan",
    description:
      "Deprecated: use the account_* tools, which this one will give way to. End a loan of an agent account, from its home project or from the borrower (agent_account:manage on either side).",
    annotations: { readOnlyHint: false, destructiveHint: false },
    schema: {
      params: agentAccountLendParamsSchema,
      result: agentAccountOkSchema,
    },
    handler: async ({ params }) =>
      this.accounts.unlendAgentAccount({
        params: {
          projectId: await this.projectOf(params),
          account: params.name,
          borrowerId: await this.borrowerOf(params.to),
        },
      }),
  });

  agent_account_move = $tool({
    title: "Move an agent account",
    description:
      "Deprecated: use the account_* tools, which this one will give way to. Give an agent account of this project another home project, as a host moves: same token, id and loans, and the new home's members manage it. Refused if the new home already has an account of that name. The project it leaves stops using it: the answer says whether it was that project's default (a default set by hand is cleared), and its prompts that name the account fail until they name another. Needs agent_account:manage in both projects.",
    annotations: { readOnlyHint: false, destructiveHint: false },
    schema: {
      params: agentAccountMoveParamsSchema,
      result: agentAccountMoveResultSchema,
    },
    handler: async ({ params }) =>
      this.accounts.moveAgentAccount({
        params: {
          projectId: await this.projectOf(params),
          account: params.name,
        },
        body: { projectId: await this.borrowerOf(params.to) },
      }),
  });

  agent_account_revoke = $tool({
    title: "Revoke an agent account",
    description:
      "Deprecated: use the account_* tools, which this one will give way to. Revoke an agent account of this project: kept as a record, never usable again, and the jobs that would use it fail. Revoke the token on Anthropic's side too. Needs agent_account:manage.",
    annotations: { readOnlyHint: false, destructiveHint: true },
    schema: {
      params: agentAccountNameParamsSchema,
      result: agentAccountResultSchema,
    },
    handler: async ({ params }) =>
      this.accounts.revokeAgentAccount({
        params: {
          projectId: await this.projectOf(params),
          account: params.name,
        },
      }),
  });

  agent_account_delete = $tool({
    title: "Delete an agent account",
    description:
      "Deprecated: use the account_* tools, which this one will give way to. Delete an agent account of this project and its loans. Jobs that ran with it keep its name. Needs agent_account:manage.",
    annotations: { readOnlyHint: false, destructiveHint: true },
    schema: {
      params: agentAccountNameParamsSchema,
      result: agentAccountOkSchema,
    },
    handler: async ({ params }) =>
      this.accounts.deleteAgentAccount({
        params: {
          projectId: await this.projectOf(params),
          account: params.name,
        },
      }),
  });

  /**
   * The borrowing project, by slug or id.
   */
  protected async borrowerOf(ref: string): Promise<number> {
    return /^\d+$/.test(ref)
      ? this.projects.resolveProjectId(Number(ref), undefined)
      : this.projects.resolveProjectId(undefined, ref);
  }
}
