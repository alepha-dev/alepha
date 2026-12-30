import type { StackDeploymentResource } from "../../../../../api/schemas/stackDeploymentResourceSchema.ts";
import type { StackRevisionResource } from "../../../../../api/schemas/stackRevisionResourceSchema.ts";

export type StackDeployRowStatus =
  | "live"
  | "succeeded"
  | "failed"
  | "queued"
  | "running"
  | "earlier"
  | "none";

/**
 * One line of the Deploys tab: a deploy, or a revision no listed deploy
 * holds. `earlier` is one deployed here before the deploys listed, `none` one
 * never deployed here.
 */
export interface StackDeployRow {
  id: string;
  revision: number;
  status: StackDeployRowStatus;
  deploy?: StackDeploymentResource;
  at?: string;
}

export interface StackDeployRowsInput {
  deploys: StackDeploymentResource[];
  revisions: Pick<StackRevisionResource, "number" | "createdAt">[];
  /** The deploy the environment runs, by the server's word. */
  live?: string;
  /** The revision it runs. */
  applied?: number;
  /** Every revision deployed here, past the deploys listed. */
  deployedRevisions: number[];
}

/**
 * The deploys, newest first, and among them every revision they do not hold,
 * so that each can be compared and deployed from here. Exactly one row is
 * live once something runs, also when its deploy is older than those listed.
 */
export const stackDeployRows = (
  input: StackDeployRowsInput,
): StackDeployRow[] => {
  const rows: StackDeployRow[] = input.deploys.map((deploy) => ({
    id: deploy.id,
    revision: deploy.revision,
    status: deploy.id === input.live ? "live" : deploy.status,
    deploy,
    at: deploy.finishedAt ?? deploy.createdAt,
  }));
  const listed = new Set(rows.map((it) => it.revision));
  const older: StackDeployRow[] = [];
  if (
    input.live &&
    input.applied !== undefined &&
    !rows.some((it) => it.id === input.live)
  ) {
    listed.add(input.applied);
    older.push({
      id: `revision-${input.applied}`,
      revision: input.applied,
      status: "live",
    });
  }
  const deployed = new Set(input.deployedRevisions);
  for (const revision of input.revisions) {
    if (listed.has(revision.number)) {
      continue;
    }
    const row = {
      id: `revision-${revision.number}`,
      revision: revision.number,
    };
    if (deployed.has(revision.number)) {
      older.push({ ...row, status: "earlier" });
    } else {
      rows.push({ ...row, status: "none", at: revision.createdAt });
    }
  }
  // A deploy in flight leads, whenever it was queued.
  const inFlight = (row: StackDeployRow) =>
    row.status === "queued" || row.status === "running" ? 1 : 0;
  return [
    ...rows.sort(
      (a, b) =>
        inFlight(b) - inFlight(a) || (b.at ?? "").localeCompare(a.at ?? ""),
    ),
    ...older.sort((a, b) => b.revision - a.revision),
  ];
};
