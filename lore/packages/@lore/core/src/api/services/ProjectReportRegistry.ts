import { $inject, AlephaError } from "alepha";
import type { UserAccountToken } from "alepha/security";
import { NotFoundError } from "alepha/server";

import type { ReportsQuery } from "../schemas/reportsQuerySchema.ts";
import { ReportsOverviewRegistry } from "./ReportsOverviewRegistry.ts";

/**
 * The Reports tabs as data, for a caller with no browser (#Q3015): each module
 * registers the sections it owns, from its reports controller, and `project_report`
 * asks. Core reads no module's table.
 *
 * Reading a section with its capability off answers what is stored, like any
 * other read: disabling hides, it never deletes.
 */
export class ProjectReportRegistry {
  protected readonly overview = $inject(ReportsOverviewRegistry);
  protected readonly sections = new Map<string, ProjectReportSection>();
  protected readonly gates = new Map<string, string>();

  constructor() {
    this.register("overview", (projectId, query, user) =>
      this.overview.read(projectId, query, user),
    );
  }

  /**
   * `requires` is the permission a section asks beside `stats:read`, when it
   * names rows that have a read of their own.
   */
  public register(
    section: string,
    read: ProjectReportSection,
    requires?: string,
  ): void {
    if (this.sections.has(section)) {
      throw new AlephaError(`Report section '${section}' is registered twice`);
    }
    this.sections.set(section, read);
    if (requires) {
      this.gates.set(section, requires);
    }
  }

  public names(): string[] {
    return [...this.sections.keys()].toSorted();
  }

  public requires(section: string): string | undefined {
    return this.gates.get(section);
  }

  public async read(
    section: string,
    projectId: number,
    query: ReportsQuery,
    user: UserAccountToken,
  ): Promise<Record<string, unknown>> {
    const read = this.sections.get(section);
    if (!read) {
      throw new NotFoundError(
        `No report section '${section}'. Sections: ${this.names().join(", ")}.`,
      );
    }
    return await read(projectId, query, user);
  }
}

export type ProjectReportSection = (
  projectId: number,
  query: ReportsQuery,
  user: UserAccountToken,
) => Promise<Record<string, unknown>>;
