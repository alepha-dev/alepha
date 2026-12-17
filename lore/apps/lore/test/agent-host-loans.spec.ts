import { AgentHostService, MachineCommandTransport } from "@lore/core/api";
import { createTestProject } from "@lore/core/testing";
import {
  ConnectedMachineTransport,
  createTestMachine,
} from "@lore/core/testing/machines";
import { LorePromptsApi } from "@lore/prompts/api";
import { LoreShipApi } from "@lore/ship/api";
import { DeployTestEntities } from "@lore/ship/testing";
import {
  $hook,
  Alepha,
  RuntimeRulesProvider,
  RuntimeViolationRecorder,
} from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { describe, it } from "vitest";

import { registerTestMachines } from "./fixtures/automationWorld.ts";

/**
 * The `machines` reads that reach the database, with their query.
 */
class MachineReads {
  public readonly queries: Array<{ where?: unknown }> = [];

  protected readonly onRead = $hook({
    on: "repository:read:before",
    handler: ({ tableName, query }) => {
      if (tableName === "machines") {
        this.queries.push((query ?? {}) as { where?: unknown });
      }
    },
  });
}

/**
 * A project's Agent hosts are its own machines and the ones lent to it
 * (#Q5337): read by those ids, never by reading every machine and
 * filtering, which ran on every chat agents request and MCP call.
 */
describe("AgentHostService.listWithLoans", () => {
  it("reads only the project's own machines and the ones lent to it", async ({
    expect,
  }) => {
    const alepha = Alepha.create({
      env: { LOG_LEVEL: "error", DATABASE_URL: ":memory:" },
    });
    alepha.with({
      provide: MachineCommandTransport,
      use: ConnectedMachineTransport,
    });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    alepha.with(LoreShipApi);
    alepha.with(LorePromptsApi);
    alepha.inject(DeployTestEntities);
    const reads = alepha.inject(MachineReads);
    const violations = alepha.inject(RuntimeViolationRecorder);
    await registerTestMachines(alepha);
    await alepha.start();

    const home = await createTestProject(alepha);
    await createTestMachine(alepha, { slug: "own", projectId: home.id });
    await createTestMachine(alepha, { slug: "lent", lendTo: [home.id] });
    await createTestMachine(alepha, { slug: "elsewhere" });
    const alone = await createTestProject(alepha);

    const service = alepha.inject(AgentHostService);
    reads.queries.length = 0;

    const listed = await alepha
      .inject(RuntimeRulesProvider)
      .runUnit({ kind: "request", route: "/mcp" }, () =>
        service.listWithLoans(home.id),
      );
    expect(listed.map((it) => it.machine.slug)).toEqual(["lent", "own"]);
    expect(await service.listWithLoans(alone.id)).toEqual([]);

    // Every read names the machines it wants.
    expect(reads.queries).toHaveLength(2);
    for (const query of reads.queries) expect(query.where).toBeDefined();
    violations.expectNone();
    await alepha.stop();
  });
});
