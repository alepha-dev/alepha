import { $inject } from "alepha";
import { $repository, DatabaseProvider, sql } from "alepha/orm";

import { projectErrors } from "../entities/projectErrors.ts";
import { ProjectErrorThread } from "./ProjectErrorThread.ts";

/**
 * The errors a use case run opens and resolves (#E153), written by Plan's
 * Requirements through this service: one error per failing criterion,
 * keyed `usecase:<useCaseId>:<criterionKey>`, bumped by every later failing
 * run and resolved by a passing one. Ship never reads the run tables.
 */
export class RunErrorService {
  protected readonly database = $inject(DatabaseProvider);
  protected readonly projectErrors = $repository(projectErrors);
  protected readonly thread = $inject(ProjectErrorThread);

  public fingerprint(useCaseId: number, criterionKey: string): string {
    return `usecase:${useCaseId}:${criterionKey}`;
  }

  /**
   * Open the criterion's error, or bump it and reopen it when it exists.
   */
  public async failed(input: {
    projectId: number;
    useCaseId: number;
    useCaseRunId: number;
    criterionKey: string;
    name: string;
    message: string;
    stack: string;
    at: string;
  }): Promise<void> {
    const fingerprint = this.fingerprint(input.useCaseId, input.criterionKey);
    const message = input.message.slice(0, 2000);
    const stack = input.stack.slice(0, 4096);
    // The bump and the reopen in one transaction (#Q6422): a failure between
    // them never leaves a resolved error counted but not reopened.
    const { row, reopened } = await this.database.transactional(async () => {
      // One statement on the unique `(projectId, fingerprint)`, the count
      // added in SQL (#Q6422): failures at the same time lose none.
      const row = await this.projectErrors.upsert(
        {
          projectId: input.projectId,
          fingerprint,
          name: input.name.slice(0, 200),
          message,
          stack,
          origin: "run",
          firstSeenAt: input.at,
          lastSeenAt: input.at,
          count: 1,
          status: "open",
          useCaseRunId: input.useCaseRunId,
          criterionKey: input.criterionKey,
        },
        {
          target: ["projectId", "fingerprint"],
          set: {
            message,
            stack,
            lastSeenAt: input.at,
            count: sql`${this.projectErrors.table.count} + 1`,
            useCaseRunId: input.useCaseRunId,
          },
        },
      );
      // A forwarded error keeps its quest; a resolved one reopens, guarded so
      // only one of two failures at the same time says so.
      const reopened = await this.projectErrors.updateMany(
        { id: { eq: row.id }, status: { eq: "resolved" } },
        { status: "open", resolvedAt: null as never },
      );
      return { row, reopened };
    });
    // Lore reopened it, nobody did (#E185): no actor.
    if (reopened.length > 0) {
      await this.thread.record(row.id, "run_reopened");
    }
  }

  /**
   * A passing run resolves the criterion's open error, if any.
   */
  public async passed(input: {
    projectId: number;
    useCaseId: number;
    criterionKey: string;
    at: string;
  }): Promise<boolean> {
    const fingerprint = this.fingerprint(input.useCaseId, input.criterionKey);
    const [existing] = await this.projectErrors.findMany({
      where: {
        projectId: { eq: input.projectId },
        fingerprint: { eq: fingerprint },
        status: { eq: "open" },
      },
      limit: 1,
    });
    if (!existing) return false;
    await this.projectErrors.updateById(existing.id, {
      status: "resolved",
      lastSeenAt: input.at,
      resolvedAt: input.at,
    });
    await this.thread.record(existing.id, "run_resolved");
    return true;
  }
}
