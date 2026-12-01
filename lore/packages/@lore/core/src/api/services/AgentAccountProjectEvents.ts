import { $inject } from "alepha";

import {
  AGENT_ACCOUNT_KIND_SPECS,
  AGENT_ACCOUNT_KINDS,
  agentKindSpecOf,
} from "../schemas/agentRegistry.ts";
import { ProjectEventCatalog } from "./ProjectEventCatalog.ts";

/**
 * The agent account project events (#Q4635): one is added, revoked or
 * deleted. Grouped with the hosts on the Notifications page, since an
 * account is what a project's Agent hosts sign in with. None carries the
 * secret, nor its hint: the name and the kind say which.
 */
export class AgentAccountProjectEvents {
  protected static readonly TITLES: Record<string, [string, string]> = {
    "agent_account.created": ["Agent account added", "was added"],
    "agent_account.revoked": [
      "Agent account revoked",
      "was revoked: jobs that use it fail",
    ],
    "agent_account.deleted": ["Agent account deleted", "was deleted"],
  };

  protected readonly catalog = $inject(ProjectEventCatalog);

  constructor() {
    for (const [name, [label, verb]] of Object.entries(
      AgentAccountProjectEvents.TITLES,
    )) {
      this.catalog.register({
        name,
        label,
        resource: "hosts",
        subject: "agent_account",
        fields: { account: "text", kind: "text", actor_id: "member" },
        permission: "agent_account:read",
        message: (it) => ({
          title: `The agent account ${typeof it.account === "string" ? it.account : ""} ${verb}`,
          text:
            agentKindSpecOf(typeof it.kind === "string" ? it.kind : undefined)
              ?.eventDescription ??
            AGENT_ACCOUNT_KIND_SPECS[AGENT_ACCOUNT_KINDS[0]].eventDescription,
        }),
      });
    }
  }
}
