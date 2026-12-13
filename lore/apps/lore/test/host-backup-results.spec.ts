import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  hostBackupsListResultSchema,
  hostBackupVerifyResultSchema,
  hostRestoreResultSchema,
  hostTargetProbeResultSchema,
} from "@lore/core/schemas";
import { describe, expect, it } from "vitest";

/**
 * The backup answers, pinned from the Lore side: Ship's
 * `test/fixtures/bay/backup-results/` records what each verb uploads, and the
 * schema that reads it must accept every file and strip nothing.
 */
const DIR = join(
  import.meta.dirname,
  "../../../packages/@lore/ship/test/fixtures/bay/backup-results",
);
const load = (name: string): unknown =>
  JSON.parse(readFileSync(join(DIR, name), "utf8"));

const PINNED = [
  ["backups-list.json", hostBackupsListResultSchema],
  ["backup-verify.json", hostBackupVerifyResultSchema],
  ["target-probe.json", hostTargetProbeResultSchema],
  ["restore-dry-run.json", hostRestoreResultSchema],
] as const;

describe("The results backup commands upload", () => {
  for (const [file, schema] of PINNED) {
    it(`accepts ${file} and strips nothing`, () => {
      const parsed = schema.parse(load(file));
      expect(parsed).toEqual(load(file));
    });
  }

  it("refuses a listing past its cap", () => {
    const listing = load("backups-list.json") as {
      backups: unknown[];
    };
    const big = {
      ...listing,
      backups: Array.from({ length: 501 }, () => listing.backups[0]),
    };
    expect(hostBackupsListResultSchema.safeParse(big).success).toBe(false);
  });
});
