import { projectFixture } from "@lore/core/testing";
import { ProjectShellRegistry } from "@lore/core/web";
import { Alepha } from "alepha";
import { describe, expect, it } from "vitest";

import type { ReleaseResource } from "../../../../../api/schemas/releaseResourceSchema.ts";
import { currentReleasesAtom } from "../../../atoms/currentReleasesAtom.ts";
import { WorkShell } from "../../../shell/WorkShell.ts";
import { latestReleasedVersion } from "./latestReleasedVersion.ts";

const makeRelease = (overrides: Partial<ReleaseResource>): ReleaseResource => ({
  id: 1,
  projectId: 7,
  number: 1,
  tag: "1.0.0",
  title: "1.0.0",
  description: "",
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-17T00:00:00.000Z",
  progress: { completed: 5, inProgress: 0, shelved: 0, total: 5 },
  ...overrides,
});

describe("latestReleasedVersion & WorkShell header subtitle (#Q5709)", () => {
  it("returns undefined when there are no published releases", () => {
    expect(latestReleasedVersion(undefined)).toBeUndefined();
    expect(latestReleasedVersion([])).toBeUndefined();
    expect(
      latestReleasedVersion([
        makeRelease({ id: 1, number: 1, tag: "1.4.0", releasedAt: undefined }),
      ]),
    ).toBeUndefined();
  });

  it("picks the highest version-shaped released tag, ignoring open future releases and named tags", () => {
    const releases = [
      makeRelease({
        id: 1,
        number: 1,
        tag: "0.9.0",
        releasedAt: "2026-09-01T00:00:00.000Z",
      }),
      makeRelease({
        id: 2,
        number: 2,
        tag: "1.3.0",
        releasedAt: "2026-12-15T00:00:00.000Z",
      }),
      makeRelease({
        id: 3,
        number: 3,
        tag: "1.2.1",
        releasedAt: "2026-12-18T00:00:00.000Z",
      }),
      makeRelease({
        id: 4,
        number: 4,
        tag: "demo-1",
        releasedAt: "2026-12-19T00:00:00.000Z",
      }),
      makeRelease({
        id: 5,
        number: 5,
        tag: "2.0.0",
        releasedAt: undefined,
      }),
    ];

    expect(latestReleasedVersion(releases)).toBe("1.3.0");
  });

  it("falls back to most recent releasedAt then highest number for non-version tags", () => {
    const releases = [
      makeRelease({
        id: 1,
        number: 1,
        tag: "alpha",
        title: "Alpha",
        releasedAt: "2026-10-01T00:00:00.000Z",
      }),
      makeRelease({
        id: 2,
        number: 2,
        tag: "beta",
        title: "Beta",
        releasedAt: "2026-12-01T00:00:00.000Z",
      }),
      makeRelease({
        id: 3,
        number: 3,
        tag: undefined,
        title: "Launch",
        releasedAt: "2026-12-01T00:00:00.000Z",
      }),
    ];

    expect(latestReleasedVersion(releases)).toBe("Launch");
  });

  it("registers the subtitle contribution on ProjectShellRegistry gated on plan.releases and release:read", () => {
    const alepha = Alepha.create();
    const shell = alepha.inject(ProjectShellRegistry);
    alepha.inject(WorkShell);

    expect(shell.reads()).toContain(currentReleasesAtom);

    alepha.store.set(currentReleasesAtom, [
      makeRelease({
        id: 1,
        number: 1,
        tag: "1.3.0",
        releasedAt: "2026-12-18T00:00:00.000Z",
      }),
    ]);
    const ctx = {
      routeName: "projectDashboard",
      params: {},
      get: <T>(atom: any) => alepha.store.get(atom) as T,
    };

    const allowed = projectFixture({
      capabilities: ["plan"],
      options: { plan: { releases: true } },
      permissions: ["release:read"],
    });
    expect(shell.headerSubtitleFor(allowed, ctx)).toBe("1.3.0");

    const releasesOff = projectFixture({
      capabilities: ["plan"],
      options: { plan: { releases: false } },
      permissions: ["release:read"],
    });
    expect(shell.headerSubtitleFor(releasesOff, ctx)).toBeUndefined();

    const noPermission = projectFixture({
      capabilities: ["plan"],
      options: { plan: { releases: true } },
      permissions: ["quest:read"],
    });
    expect(shell.headerSubtitleFor(noPermission, ctx)).toBeUndefined();
  });
});
