import { $inject } from "alepha";
import type { SQLLike } from "alepha/orm";

import { machineProjects } from "../entities/machineProjects.ts";
import { machines } from "../entities/machines.ts";
import {
  type ProjectMergeChange,
  type ProjectMergeConflict,
  type ProjectMergeContext,
  ProjectMergeService,
  type ProjectMergeStepPlan,
} from "./ProjectMergeService.ts";
import {
  type ProjectMergeTable,
  ProjectMergeTables,
} from "./ProjectMergeTables.ts";

/**
 * A merge moves the source's machines and their loans, the way it moves
 * hosts: a machine homed in the source comes home in the target, a slug
 * both hold is refused, and a loan both have is kept once.
 */
export class MachineProjectMerge {
  protected readonly merge = $inject(ProjectMergeService);
  protected readonly tables = $inject(ProjectMergeTables);

  protected static readonly moved: ProjectMergeTable[] = [
    {
      kind: "machine",
      entity: machines,
      keys: ["slug"],
      onCollision: "refuse",
    },
    {
      kind: "machine loan",
      entity: machineProjects,
      keys: ["machineId"],
      onCollision: "keepTarget",
    },
  ];

  constructor() {
    this.tables.prepare(MachineProjectMerge.moved);
    this.merge.registerStep({
      order: 32,
      name: "machines",
      tables: MachineProjectMerge.moved.map((table) => table.entity.name),
      plan: (context) => this.plan(context),
    });
  }

  protected async plan(
    context: ProjectMergeContext,
  ): Promise<Omit<ProjectMergeStepPlan, "name">> {
    const moved: Record<string, number> = {};
    const changed: ProjectMergeChange[] = [];
    const conflicts: ProjectMergeConflict[] = [];
    const statements: SQLLike[] = [];
    for (const table of MachineProjectMerge.moved) {
      const result = await this.tables.move(context, table);
      moved[table.entity.name] = result.moved;
      changed.push(...result.changed);
      conflicts.push(...result.conflicts);
      statements.push(...result.statements);
    }
    return {
      moved,
      renumbered: [],
      joined: [],
      changed,
      conflicts,
      statements,
    };
  }
}
