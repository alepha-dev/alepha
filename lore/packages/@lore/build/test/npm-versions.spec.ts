import { describe, it } from "vitest";

import { NpmVersions } from "../src/api/index.ts";

describe("NpmVersions (#Q6632)", () => {
  it("orders versions by semver's precedence", ({ expect }) => {
    const ordered = [
      "0.9.10",
      "1.0.0-alpha",
      "1.0.0-alpha.1",
      "1.0.0-beta.2",
      "1.0.0-beta.11",
      "1.0.0-rc.1",
      "1.0.0",
      "1.2.0",
      "1.10.0",
      "2.0.0",
    ];
    expect([...ordered].toReversed().sort(NpmVersions.compare)).toEqual(
      ordered,
    );
    expect(NpmVersions.compare("1.0.0+a", "1.0.0+b")).toBe(0);
  });

  it("says how far apart two versions are", ({ expect }) => {
    for (const [installed, latest, update] of [
      ["1.2.3", "2.0.0", "major"],
      ["1.2.3", "4.1.0", "major"],
      ["1.2.3", "1.3.0", "minor"],
      ["1.2.3", "1.2.4", "patch"],
      ["1.2.3", "1.2.3", "same"],
      // Under 0.x a minor may break.
      ["0.2.3", "0.3.0", "major"],
      ["0.2.3", "0.2.4", "patch"],
      ["0.9.0", "1.0.0", "major"],
      // And under 0.0.x a patch.
      ["0.0.3", "0.0.4", "major"],
      ["0.0.0-rc.1", "0.0.0", "patch"],
      // Ahead of the `latest` tag.
      ["3.0.0", "2.9.0", "same"],
      ["3.0.0-rc.1", "2.9.0", "same"],
      ["3.0.0-rc.1", "3.0.0", "patch"],
      // A prerelease is never offered.
      ["1.0.0-beta.1", "1.0.0-beta.2", "same"],
      ["1.0.0", "2.0.0-beta.2", "same"],
    ] as const) {
      expect(
        NpmVersions.updateOf(installed, latest),
        `${installed} to ${latest}`,
      ).toBe(update);
    }
  });

  it("finds the newest release a caret accepts", ({ expect }) => {
    const releases = [
      "2.1.0",
      "2.0.0",
      "1.10.0",
      "1.9.0",
      "1.11.0-rc.1",
      "0.2.9",
      "0.2.4",
      "0.0.4",
      "3.0.0",
    ].map((version) => ({ version, at: "2026-01-01T00:00:00.000Z" }));
    for (const [installed, latest, inRange] of [
      ["1.2.3", "2.1.0", "1.10.0"],
      ["1.10.0", "2.1.0", undefined],
      ["2.0.0", "2.1.0", "2.1.0"],
      ["0.2.3", "2.1.0", "0.2.9"],
      ["0.0.3", "2.1.0", undefined],
      // Ahead of the `latest` tag: never a downgrade.
      ["2.2.0", "2.1.0", undefined],
    ] as const) {
      expect(
        NpmVersions.inRange(installed, latest, releases),
        `${installed} up to ${latest}`,
      ).toBe(inRange);
    }
  });

  it("counts from the first release out, a backport and a prerelease aside", ({
    expect,
  }) => {
    const releases = [
      { version: "3.0.0", at: "2026-09-01T00:00:00.000Z" },
      { version: "2.0.0", at: "2026-03-01T00:00:00.000Z" },
      { version: "2.0.0-rc.1", at: "2026-01-01T00:00:00.000Z" },
      // Backported after 2.0.0 was out.
      { version: "1.2.4", at: "2026-06-01T00:00:00.000Z" },
      { version: "1.2.3", at: "2025-12-01T00:00:00.000Z" },
      // Above the `latest` tag.
      { version: "4.0.0", at: "2026-02-01T00:00:00.000Z" },
    ];
    expect(NpmVersions.behindSince("1.2.3", "3.0.0", releases)).toBe(
      "2026-03-01T00:00:00.000Z",
    );
    expect(
      NpmVersions.missed("1.2.3", "3.0.0", releases).map((it) => it.version),
    ).toEqual(["3.0.0", "2.0.0", "1.2.4"]);
    expect(NpmVersions.behindSince("3.0.0", "3.0.0", releases)).toBeUndefined();
    expect(NpmVersions.behindSince("1.2.3", "3.0.0", [])).toBeUndefined();
  });
});
