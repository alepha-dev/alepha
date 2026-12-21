import { $inject } from "alepha";
import type { UserAccountToken } from "alepha/security";

import type { CapabilityKey } from "../schemas/capabilityKeySchema.ts";
import {
  REPORTS_ATTENTION_KINDS,
  type ReportsOverview,
} from "../schemas/reportsOverviewSchema.ts";
import type { ReportsQuery } from "../schemas/reportsQuerySchema.ts";
import { ProjectPermissions } from "../security/ProjectPermissions.ts";
import { ProjectSecurityService } from "./ProjectSecurityService.ts";

/**
 * The Overview tab's parts (#Q5981), as each module registers them: core reads
 * no module's table, so it asks. A part whose capability is off, or whose rows
 * the reader may not read, is never asked for.
 */
export class ReportsOverviewRegistry {
  protected readonly security = $inject(ProjectSecurityService);
  protected readonly permissions = $inject(ProjectPermissions);
  protected readonly sources: ReportsOverviewSource[] = [];

  public register(source: ReportsOverviewSource): void {
    this.sources.push(source);
  }

  public async read(
    projectId: number,
    query: ReportsQuery,
    user: UserAccountToken,
  ): Promise<ReportsOverview> {
    const capabilities = await this.security.capabilitiesOf(projectId);
    const parts = await Promise.all(
      this.sources.map(async (source) => {
        const options = capabilities[source.capability];
        const enabled =
          !!options && (!source.option || options[source.option] === true);
        const readable =
          enabled &&
          (!source.requires ||
            (await this.permissions.can(projectId, user, source.requires)));
        return readable ? await source.read(projectId, query) : {};
      }),
    );
    return {
      ...(Object.assign({}, ...parts) as ReportsOverviewPart),
      attention: parts
        .flatMap((part) => part.attention ?? [])
        .toSorted(
          (a, b) =>
            REPORTS_ATTENTION_KINDS.indexOf(a.kind) -
            REPORTS_ATTENTION_KINDS.indexOf(b.kind),
        ),
    };
  }
}

export type ReportsOverviewPart = Partial<ReportsOverview>;

export interface ReportsOverviewSource {
  capability: CapabilityKey;
  /**
   * The option of {@link capability} the part hangs off, when it hangs off one.
   */
  option?: string;
  /**
   * The permission its rows ask for, beside `stats:read`.
   */
  requires?: string;
  read: (
    projectId: number,
    query: ReportsQuery,
  ) => Promise<ReportsOverviewPart>;
}
