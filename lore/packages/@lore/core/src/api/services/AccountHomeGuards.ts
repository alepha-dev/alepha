import { $inject } from "alepha";
import { $repository } from "alepha/orm";
import { ConflictError } from "alepha/server";

import { accounts } from "../entities/accounts.ts";
import { ProjectDeletionService } from "./ProjectDeletionService.ts";

/**
 * A project that is the home of a live account is not deleted (#E206), as
 * a host's home is not (`HostHomeGuards`): refused, naming the accounts,
 * until they are moved, revoked or deleted. Other projects may borrow
 * them, and a cascade would take their credentials away in silence.
 *
 * A revoked account is a record, not a credential: it does not hold the
 * project back. Nothing injects this; it registers itself.
 */
export class AccountHomeGuards {
  protected readonly accounts = $repository(accounts);
  protected readonly deletion = $inject(ProjectDeletionService);

  /**
   * How many accounts a refusal names before it counts the rest.
   */
  protected readonly nameLimit = 5;

  constructor() {
    this.deletion.registerGuard({
      name: "accounts",
      check: async (projectId) => {
        const rows = await this.accounts.findMany({
          where: { projectId: { eq: projectId }, revokedAt: { isNull: true } },
          columns: ["name"],
          orderBy: [{ column: "name", direction: "asc" }],
        });
        if (rows.length === 0) return;
        const names = rows.map((row) => row.name);
        const rest = names.length - this.nameLimit;
        throw new ConflictError(
          `This project is the home of ${names.length === 1 ? "the account" : "the accounts"} ${names
            .slice(0, this.nameLimit)
            .join(
              ", ",
            )}${rest > 0 ? ` and ${rest} more` : ""}. Move, revoke or delete them first: other projects may borrow them.`,
        );
      },
    });
  }
}
