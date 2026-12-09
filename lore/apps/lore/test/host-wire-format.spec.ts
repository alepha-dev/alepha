import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import {
  hostClientFrameSchema,
  hostServerFrameSchema,
} from "@lore/core/schemas";
import { describe, expect, it } from "vitest";

/**
 * Wire format v1, pinned from the Lore side.
 *
 * Bay's `bay/internal/connector/testdata/wire-v1` holds one frame of each
 * kind, copied in Ship's `test/fixtures/bay/wire-v1`. The Go suite proves its
 * structs read and write exactly those bytes; this spec proves the same files
 * validate against core's `$channel` schemas, the format's source of truth
 * (#E166 moved them from Ship). Both suites read the same frames, so neither
 * side can move the vocabulary without the copy, and then the other suite,
 * going red. Folio #1198 is the readable copy.
 */
const FIXTURES = join(
  import.meta.dirname,
  "../../../packages/@lore/ship/test/fixtures/bay/wire-v1",
);

const SERVER_FRAMES = [
  "welcome.json",
  "config.json",
  "command-restart.json",
  "command-deploy.json",
  "command-stop.json",
  "command-start.json",
  "command-backup.json",
  "command-logs.json",
  "command-restore.json",
  "command-backup-policy.json",
  "command-remove.json",
  "command-upgrade.json",
  "command-job-run.json",
  "command-job-cancel.json",
  "command-job-message.json",
  "command-job-workspace-remove.json",
  "command-jobs-limits.json",
  "query.json",
  "frontdoor-token.json",
];

const CLIENT_FRAMES = [
  "hello.json",
  "ack-running.json",
  "ack-done.json",
  "ack-deploy-done.json",
  "ack-failed.json",
  "ack-job-timed-out.json",
  "ack-job-failed.json",
  "log.json",
  "stats.json",
  "inventory.json",
  "event.json",
  "frontdoor-ack.json",
];

/**
 * The job spec Bay pulls for a job-run (#Q4639): not a frame, the body of
 * `GET /estates/commands/<id>/job`. Bay's `TestJobSpecFixture` proves its
 * `jobSpec` reads it; this suite proves it holds what Lore sends.
 */
const SPECS = ["job-spec.json"];

const load = (name: string): unknown =>
  JSON.parse(readFileSync(join(FIXTURES, name), "utf8"));

describe("Host wire format v1, shared with Bay", () => {
  it("holds exactly the frames both suites pin, and nothing unnamed", () => {
    const names = readdirSync(FIXTURES).sort();
    expect(names).toEqual(
      [...SERVER_FRAMES, ...CLIENT_FRAMES, ...SPECS].sort(),
    );
  });

  it("pins the job spec's agent account: one variable Bay reads, and its value", () => {
    const spec = load("job-spec.json") as {
      agentAccount?: { env: string; value: string };
    };
    expect(Object.keys(spec.agentAccount ?? {}).sort()).toEqual([
      "env",
      "value",
    ]);
    expect(["CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY"]).toContain(
      spec.agentAccount?.env,
    );
  });

  for (const name of SERVER_FRAMES) {
    it(`emits ${name} as a frame Lore sends`, () => {
      const parsed = hostServerFrameSchema.parse(load(name));
      // Parsing strips nothing: the fixture is the whole frame.
      expect(parsed).toEqual(load(name));
    });
  }

  for (const name of CLIENT_FRAMES) {
    it(`accepts ${name} as a frame Bay sends`, () => {
      const parsed = hostClientFrameSchema.parse(load(name));
      expect(parsed).toEqual(load(name));
    });
  }

  /**
   * The inventory's optionality is the point, not an oversight: Bay reads
   * each host fact independently and degrades one unreadable `/proc` file to
   * an absent field. A required field here would turn a container without
   * `/proc/loadavg` into a machine that reports nothing at all.
   */
  it("accepts an inventory whose host reported almost nothing", () => {
    const frame = load("inventory.json") as Record<string, unknown>;
    expect(hostClientFrameSchema.parse({ ...frame, host: {} })).toBeDefined();
    expect(
      hostClientFrameSchema.parse({ ...frame, host: { cores: 2 } }),
    ).toBeDefined();
  });

  it("bounds what a machine may push into the row", () => {
    const frame = load("inventory.json") as Record<string, unknown>;
    const app = (frame.apps as Record<string, unknown>[])[0];
    // A host with 500 instances is a bug or an attack, not a page.
    expect(() =>
      hostClientFrameSchema.parse({
        ...frame,
        apps: Array.from({ length: 201 }, () => app),
      }),
    ).toThrow();
    expect(() =>
      hostClientFrameSchema.parse({
        ...frame,
        apps: [{ ...app, problems: Array.from({ length: 11 }, () => "x") }],
      }),
    ).toThrow();
    expect(() =>
      hostClientFrameSchema.parse({
        ...frame,
        apps: [{ ...app, domains: Array.from({ length: 21 }, () => "a.dev") }],
      }),
    ).toThrow();
    expect(() =>
      hostClientFrameSchema.parse({
        ...frame,
        apps: [{ ...app, lastBackupError: "x".repeat(2001) }],
      }),
    ).toThrow();
    // Refused rather than clamped: a negative byte count is a broken reading,
    // and storing a zero for it would be inventing a measurement.
    expect(() =>
      hostClientFrameSchema.parse({ ...frame, host: { memTotalBytes: -1 } }),
    ).toThrow();
    expect(() =>
      hostClientFrameSchema.parse({ ...frame, host: { load1: -0.1 } }),
    ).toThrow();
  });

  it("never lets a token ride the front door on welcome or config", () => {
    const config = load("config.json") as Record<string, unknown>;
    const parsed = hostServerFrameSchema.parse({
      ...config,
      frontDoor: { mode: "cloudflare", tunnelId: "t", token: "secret" },
    }) as { frontDoor?: Record<string, unknown> };
    // Bay caches this frame on disk and prints it: the token has its own
    // frame, and a key named so here is stripped before it is sent.
    expect(parsed.frontDoor).toEqual({ mode: "cloudflare", tunnelId: "t" });
  });

  it("refuses an ack past the limits Bay cuts to", () => {
    const ack = load("ack-failed.json") as Record<string, unknown>;
    expect(() =>
      hostClientFrameSchema.parse({ ...ack, reason: "x".repeat(2001) }),
    ).toThrow();
    expect(() =>
      hostClientFrameSchema.parse({ ...ack, step: "x".repeat(33) }),
    ).toThrow();
    // At the limit, which is where Bay's NewAck stops.
    expect(
      hostClientFrameSchema.parse({
        ...ack,
        reason: "x".repeat(2000),
        step: "x".repeat(32),
      }),
    ).toBeDefined();
  });
});
