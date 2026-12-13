import { $inject } from "alepha";
import { $repository } from "alepha/orm";
import { ConflictError } from "alepha/server";

import { machines } from "../entities/machines.ts";
import { ProjectDeletionService } from "./ProjectDeletionService.ts";

/**
 * A project that is the home of a machine is not deleted from under it:
 * the machine is moved or deleted first, the way a host is. Its loans to
 * other projects go with their project, by cascade.
 */
export class MachineHomeGuards {
  protected readonly machines = $repository(machines);
  protected readonly deletion = $inject(ProjectDeletionService);

  constructor() {
    this.deletion.registerGuard({
      name: "machines",
      check: async (projectId) => {
        const rows = await this.machines.findMany({
          where: { projectId: { eq: projectId } },
          columns: ["slug"],
          orderBy: [{ column: "slug", direction: "asc" }],
          limit: 6,
        });
        if (rows.length === 0) {
          return;
        }
        const slugs = rows.slice(0, 5).map((row) => row.slug);
        throw new ConflictError(
          `This project is the home of ${rows.length === 1 ? "the machine" : "the machines"} ${slugs.join(", ")}${rows.length > 5 ? " and more" : ""}. Move or delete them first.`,
        );
      },
    });
  }
}
