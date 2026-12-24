import { $repository } from "alepha/orm";
import { BadRequestError } from "alepha/server";

import { releases } from "../entities/releases.ts";

/**
 * What `releases.dependsOn` is allowed to say: a release of the same project,
 * never itself, never closing a cycle (#Q6321). What the link refuses is
 * `ReleaseGateService`'s. The twin of `EpicDependencyService`, one level up.
 */
export class ReleaseDependencyService {
  protected readonly releases = $repository(releases);

  /**
   * Validate a proposed predecessor and return the id to store.
   *
   * `null` clears the link and is always accepted. A published predecessor is
   * accepted too: it holds nothing back, and records the order.
   *
   * @param releaseId the release being written, or `undefined` on create,
   *   where no row exists yet, so neither a self-reference nor a cycle can.
   */
  public async resolve(
    projectId: number,
    releaseId: number | undefined,
    dependsOn: number | null,
  ): Promise<number | null> {
    if (dependsOn === null) return null;

    if (dependsOn === releaseId) {
      throw new BadRequestError("A release cannot depend on itself");
    }

    // One query for the whole project's edges rather than one per hop: a
    // project has tens of releases.
    const rows = await this.releases.findMany({
      where: { projectId: { eq: projectId } },
      columns: ["id", "dependsOn"],
    });
    const predecessorOf = new Map(
      rows.map((row) => [row.id, row.dependsOn ?? undefined]),
    );
    if (!predecessorOf.has(dependsOn)) {
      throw new BadRequestError("dependsOn release not found in this project");
    }

    if (releaseId !== undefined) {
      this.assertNoCycle(predecessorOf, releaseId, dependsOn);
    }
    return dependsOn;
  }

  /**
   * Refuse a write that would close a loop: `A → B → A` is an order nothing
   * can follow. Walks up from the proposed predecessor; a loop already
   * upstream, which this write did not create, ends the walk.
   */
  protected assertNoCycle(
    predecessorOf: Map<number, number | undefined>,
    releaseId: number,
    dependsOn: number,
  ): void {
    const seen = new Set<number>();
    let cursor: number | undefined = dependsOn;
    while (cursor !== undefined && !seen.has(cursor)) {
      if (cursor === releaseId) {
        throw new BadRequestError(
          "That would make the release depend on itself through another release",
        );
      }
      seen.add(cursor);
      cursor = predecessorOf.get(cursor);
    }
  }
}
