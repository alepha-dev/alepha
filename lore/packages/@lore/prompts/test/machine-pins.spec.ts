import { MachineConsoleService } from "@lore/core/api";
import { CoreTestEntities, createTestProject } from "@lore/core/testing";
import { createTestMachine } from "@lore/core/testing/machines";
import { Alepha } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import { LorePromptsApi, promptQueue, prompts } from "../src/api/index.ts";

class PromptRows {
  public readonly prompts = $repository(prompts);
  public readonly queue = $repository(promptQueue);
}

/**
 * A prompt pinned to a machine by its slug follows a rename (#Q4677), and
 * lets go of a machine its project lost (#Q4652).
 */
describe("prompt machine pins", () => {
  let alepha: Alepha;
  let rows: PromptRows;
  let machines: MachineConsoleService;

  beforeEach(async () => {
    alepha = Alepha.create({
      env: {
        LOG_LEVEL: "error",
        SERVER_PORT: 0,
        DATABASE_URL: ":memory:",
        APP_SECRET: "a-strong-and-unique-app-secret-for-tests",
      },
    });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    alepha.with(LorePromptsApi);
    alepha.inject(CoreTestEntities);
    rows = alepha.inject(PromptRows);
    await alepha.start();
    machines = alepha.inject(MachineConsoleService);
  });

  afterEach(async () => {
    await alepha.stop();
  });

  /** A machine homed in one project and lent to another. */
  const world = async () => {
    const home = await createTestProject(alepha);
    const borrower = await createTestProject(alepha);
    const other = await createTestProject(alepha);
    const machine = await createTestMachine(alepha, {
      slug: "ovh",
      projectId: home.id,
      lendTo: [borrower.id],
    });
    const pinned = async (projectId: number) =>
      (
        await rows.prompts.create({
          projectId,
          name: "triage",
          host: "ovh",
        })
      ).id;
    return {
      home,
      borrower,
      machine,
      atHome: await pinned(home.id),
      borrowing: await pinned(borrower.id),
      elsewhere: await pinned(other.id),
    };
  };

  const hostOf = async (promptId: string) =>
    (await rows.prompts.getById(promptId)).host ?? null;

  it("moves the pins and the queued runs to a renamed machine's slug", async ({
    expect,
  }) => {
    const w = await world();
    const waiting = await rows.queue.create({
      projectId: w.borrower.id,
      prompt: "triage",
      key: "{}",
      host: "ovh",
      cause: { kind: "hand" },
    });

    await machines.rename(w.machine, { slug: "vps" });

    expect(await hostOf(w.atHome)).toBe("vps");
    expect(await hostOf(w.borrowing)).toBe("vps");
    expect(await hostOf(w.elsewhere)).toBe("ovh");
    expect((await rows.queue.getById(waiting.id)).host).toBe("vps");
  });

  it("unpins the prompts of a project whose loan ends, and no other", async ({
    expect,
  }) => {
    const w = await world();

    await machines.unlend(w.machine, w.borrower.id);

    expect(await hostOf(w.borrowing)).toBeNull();
    expect(await hostOf(w.atHome)).toBe("ovh");
    expect(await hostOf(w.elsewhere)).toBe("ovh");
  });

  it("unpins every project of a deleted machine", async ({ expect }) => {
    const w = await world();

    await machines.delete(w.machine);

    expect(await hostOf(w.atHome)).toBeNull();
    expect(await hostOf(w.borrowing)).toBeNull();
    expect(await hostOf(w.elsewhere)).toBe("ovh");
  });
});
