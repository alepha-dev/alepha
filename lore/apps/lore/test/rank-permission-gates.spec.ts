import { Alepha } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { $action, AlephaServer } from "alepha/server";
import { afterAll, beforeAll, describe, it } from "vitest";

import { bootLore } from "./fixtures/bootLore.ts";

/**
 * `$secure({ permissions })` asks the INSTANCE role, which grants every account
 * the whole of what a rank can hold: on a permission a project's rank decides,
 * it refuses nobody. `$ownsProject` and `$ownsOrganization` ask the rank.
 *
 * An action behind the first alone is a rank anybody can step around. That is
 * how a Member could invite whoever they liked (#Q6394), and
 * `member-access-sweep.spec.ts` missed it, the project being named by neither
 * a path parameter nor a `projectId`. This spec reads what every action
 * declares instead, however it names its project.
 */

/**
 * The actions where the instance role is the right question, or where the rank
 * is asked elsewhere, and why.
 */
const INSTANCE_GATED: Record<string, string> = {
  // An act on the instance or on the caller's own account: no project yet.
  checkProjectName: "no project exists yet",
  createProject: "no project exists yet",
  createApiKey: "the caller's own keys",
  getApiKeyOptions: "the caller's own keys",
  listApiKeys: "the caller's own keys",
  rotateMyApiKey: "the caller's own keys",
  revokeMyApiKey: "the caller's own keys",
  // Reads the projects the caller is a member of, and no other.
  getMyProjects: "only the caller's own memberships",
  getHomeOverview: "only the caller's own memberships",
  getHomeBoard: "only the caller's own memberships",
  searchAll: "asks the rank of each of the caller's projects in its handler",
  getProjectBySlug: "checks the membership in its handler",
  leaveProject: "ends the caller's own membership",
  // The handler hands over to something that asks the rank.
  fileResource: "calls the resource's own action, which asks the rank",
  unfileResource: "calls the resource's own action, which asks the rank",
  streamFile: "LoreFileAccessProvider asks what holds the file",
  // Stores a file attached to nothing: the action that places it on a quest,
  // a folio or a run asks the rank.
  uploadFile: "the file belongs to nobody yet",
  uploadAttachment: "the file belongs to nobody yet",
  uploadFolioAttachment: "the file belongs to nobody yet",
  uploadRunEvidence: "the file belongs to nobody yet",
};

interface GateMetadata {
  options?: {
    guard?: unknown;
    permissions?: Array<string | { group?: string; name: string }>;
  };
}

const permissionsOf = (gate: GateMetadata): string[] =>
  (gate.options?.permissions ?? []).map((it) =>
    typeof it === "string" ? it : it.group ? `${it.group}:${it.name}` : it.name,
  );

describe("actions gated by a rank permission", () => {
  let alepha: Alepha;

  beforeAll(async () => {
    alepha = Alepha.create({
      env: { LOG_LEVEL: "error", SERVER_PORT: 0, DATABASE_URL: ":memory:" },
    });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    bootLore(alepha, ["api"]);
    await alepha.start();
  });

  afterAll(async () => {
    await alepha?.stop();
  });

  it("ask the rank, not the instance role, unless the list says why", ({
    expect,
  }) => {
    const instanceGated: Record<string, string[]> = {};
    for (const action of alepha.primitives($action)) {
      const gates = action.handler.metadata as unknown as GateMetadata[];
      // `$owns`, which every ownership gate is made of, is a `$secure` whose
      // guard asks the rank for the same permissions.
      const byRank = gates.filter((it) => it.options?.guard);
      const asked = new Set(byRank.flatMap(permissionsOf));
      const alone = gates
        .filter((it) => !it.options?.guard)
        .flatMap(permissionsOf)
        .filter((it) => !it.startsWith("admin:") && !asked.has(it));
      if (alone.length > 0) instanceGated[action.name] = alone;
    }
    expect(Object.keys(instanceGated).sort()).toEqual(
      Object.keys(INSTANCE_GATED).sort(),
    );
  });
});
