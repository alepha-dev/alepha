import { describe, it } from "vitest";

import type { StackDeploymentResource } from "../../../../../api/schemas/stackDeploymentResourceSchema.ts";
import { stackDeployRows } from "./stackDeployRow.ts";

const day = (n: number) =>
  `2026-12-${String(n).padStart(2, "0")}T10:00:00.000Z`;

const deploy = (
  id: string,
  revision: number,
  status: StackDeploymentResource["status"],
  at: number,
) =>
  ({
    id,
    revision,
    status,
    createdAt: day(at),
    finishedAt:
      status === "queued" || status === "running" ? undefined : day(at),
  }) as StackDeploymentResource;

const revisions = [5, 4, 3, 2, 1].map((number) => ({
  number,
  createdAt: day(number),
}));

const read = (rows: ReturnType<typeof stackDeployRows>) =>
  rows.map((row) => `${row.id} r${row.revision} ${row.status}`);

describe("stackDeployRows", () => {
  it("marks the server's live deploy alone, a rollback leaving the older success of the same revision as it was", ({
    expect,
  }) => {
    const rows = stackDeployRows({
      deploys: [
        deploy("d3", 2, "succeeded", 12),
        deploy("d2", 3, "succeeded", 11),
        deploy("d1", 2, "succeeded", 10),
      ],
      revisions: revisions.slice(2),
      live: "d3",
      applied: 2,
      deployedRevisions: [2, 3, 1],
    });
    expect(read(rows)).toEqual([
      "d3 r2 live",
      "d2 r3 succeeded",
      "d1 r2 succeeded",
      "revision-1 r1 earlier",
    ]);
  });

  it("keeps one live row when the deploy that runs is older than those listed", ({
    expect,
  }) => {
    const rows = stackDeployRows({
      deploys: [deploy("d9", 4, "failed", 20), deploy("d8", 3, "failed", 19)],
      revisions,
      live: "d1",
      applied: 3,
      deployedRevisions: [4, 3, 1],
    });
    expect(read(rows)).toEqual([
      "d9 r4 failed",
      "d8 r3 failed",
      "revision-5 r5 none",
      "revision-2 r2 none",
      "revision-3 r3 live",
      "revision-1 r1 earlier",
    ]);
  });

  it("lists every revision of a stack nothing deployed", ({ expect }) => {
    const rows = stackDeployRows({
      deploys: [],
      revisions: revisions.slice(3),
      deployedRevisions: [],
    });
    expect(read(rows)).toEqual(["revision-2 r2 none", "revision-1 r1 none"]);
  });

  it("puts the deploy in flight first, before a revision uploaded since", ({
    expect,
  }) => {
    const rows = stackDeployRows({
      deploys: [deploy("d1", 4, "running", 4)],
      revisions,
      deployedRevisions: [4],
    });
    expect(read(rows).slice(0, 2)).toEqual([
      "d1 r4 running",
      "revision-5 r5 none",
    ]);
  });
});
