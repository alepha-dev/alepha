import { Alepha } from "alepha";
import { AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import { DeployRunner, LoreShipApi } from "../src/api/index.ts";

type Step = { name: string; handler: () => Promise<unknown> };

class TestDeployRunner extends DeployRunner {
  public testRunner = (): ((step: Step | Step[]) => Promise<unknown>) =>
    this.runner(undefined);
}

/**
 * A deploy's steps read the build from memory, so nothing they await lets
 * I/O in: without a turn between two of them they held the event loop as one
 * block, from the end of the unpack to the first request to Cloudflare
 * (#Q6490).
 */
describe("a deploy's steps yield to the event loop", () => {
  let alepha: Alepha;

  beforeEach(async () => {
    alepha = Alepha.create({
      env: { LOG_LEVEL: "error", SERVER_PORT: 0, DATABASE_URL: ":memory:" },
    });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(LoreShipApi);
    alepha.with(TestDeployRunner);
    await alepha.start();
  });

  afterEach(async () => {
    await alepha.stop();
  });

  it("before each step, alone or in a group", async ({ expect }) => {
    const run = alepha.inject(TestDeployRunner).testRunner();
    let turns = 0;
    let watching = true;
    const watch = () => {
      turns++;
      if (watching) setTimeout(watch, 0);
    };
    setTimeout(watch, 0);

    const seen: number[] = [];
    const step = { name: "step", handler: async () => seen.push(turns) };
    await run(step);
    await run([step]);
    await run(step);
    watching = false;

    // Each step saw at least one more turn of the loop than the one before.
    expect(seen).toHaveLength(3);
    expect(seen[1]).toBeGreaterThan(seen[0]!);
    expect(seen[2]).toBeGreaterThan(seen[1]!);
  });
});
