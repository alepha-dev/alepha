import { projectEvents } from "@lore/core/api";
import { jobKeys } from "@lore/core/schemas";
import { Alepha, RuntimeViolationRecorder } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity, type UserAccountToken } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  LoreShipApi,
  ProjectErrorController,
  SigilIngestService,
} from "../src/api/index.ts";
import { ErrorTrustEvents } from "../src/api/services/ErrorTrustEvents.ts";
import { UptimeErrorService } from "../src/api/services/UptimeErrorService.ts";
import {
  projectErrorEvents,
  projectErrors,
  type Sigil,
  sigils,
} from "../src/schemas/index.ts";
import { createTestProject, DeployTestEntities } from "../src/testing/index.ts";

class Repos {
  sigils = $repository(sigils);
  errors = $repository(projectErrors);
  keys = $repository(jobKeys);
  threadLines = $repository(projectErrorEvents);
  projectEvents = $repository(projectEvents);
}

const setup = async () => {
  const alepha = Alepha.create({
    env: { LOG_LEVEL: "error", DATABASE_URL: ":memory:" },
  });
  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  alepha.with(LoreShipApi);
  const entities = alepha.inject(DeployTestEntities);
  const repos = alepha.inject(Repos);
  alepha.inject(RuntimeViolationRecorder);
  await alepha.start();
  const created = await entities.users.create({});
  const owner: UserAccountToken = { id: created.id, roles: ["user"] };
  const project = await createTestProject(alepha, { createdBy: owner.id });
  const sigil: Sigil = await repos.sigils.create({
    projectId: project.id,
    name: "acme/production",
    tokenHash: "hash-trust",
    tokenPrefix: "sg_trust",
    kinds: ["errors"],
  });
  return {
    alepha,
    repos,
    owner,
    projectId: project.id,
    sigil,
    controller: alepha.inject(ProjectErrorController),
    ingest: alepha.inject(SigilIngestService),
  };
};

type World = Awaited<ReturnType<typeof setup>>;

const report = (
  w: World,
  message: string,
  origin: "client" | "server" = "client",
) =>
  w.ingest.absorb(w.sigil, {
    errors: [
      {
        name: "TypeError",
        message,
        // The fingerprint is the name and the first frame: one frame per
        // message makes one group per message.
        stack: `TypeError: ${message}\n    at ${message} (app.js:12:3)`,
        sourceUrl: "https://acme.example/cart",
        origin,
      },
    ],
  } as never);

const group = async (w: World, message: string) => {
  const [row] = await w.repos.errors.findMany({
    where: { message: { eq: message } },
  });
  if (!row) throw new Error(`no group "${message}"`);
  return row;
};

/**
 * The caller an agent's job key makes: an API key whose `job_keys` row pins
 * it to the project (#Q3995).
 */
const asJob = async (w: World): Promise<UserAccountToken> => {
  const apiKeyId = crypto.randomUUID();
  await w.repos.keys.create({
    apiKeyId,
    jobId: crypto.randomUUID(),
    projectId: w.projectId,
    userId: w.owner.id,
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  });
  return {
    ...w.owner,
    credential: { type: "api-key", id: apiKeyId },
  } as UserAccountToken;
};

/**
 * Error text comes from an ingest open to anyone (#Q4233): no agent reads a
 * group until a member trusted it, the same rule as a feedback item's
 * (#Q4216).
 */
describe("error group Trust", () => {
  let w: World;
  beforeEach(async () => {
    w = await setup();
  });
  afterEach(async () => {
    await w.alepha.stop();
  });

  it("lists only trusted groups to a job key, and says how many wait", async ({
    expect,
  }) => {
    await report(w, "first");
    await report(w, "second");
    const [first] = await w.repos.errors.findMany({
      where: { message: { eq: "first" } },
    });
    if (!first) throw new Error("no group");

    const member = await w.controller.listProjectErrors.run(
      { params: { projectId: w.projectId }, query: {} },
      { user: w.owner },
    );
    expect(member.items).toHaveLength(2);
    expect(member.awaitingTrust).toBe(2);

    const job = await asJob(w);
    const before = await w.controller.listProjectErrors.run(
      { params: { projectId: w.projectId }, query: {} },
      { user: job },
    );
    expect(before.items).toEqual([]);
    expect(before.awaitingTrust).toBe(2);
    // An untrusted group cannot be acted on with a key either.
    await expect(
      w.controller.resolveProjectError.run(
        { params: { projectId: w.projectId, errorId: first.id } },
        { user: job },
      ),
    ).rejects.toThrow("is not trusted yet");
    await expect(
      w.controller.forwardProjectErrorToQuest.run(
        { params: { projectId: w.projectId, errorId: first.id }, body: {} },
        { user: job },
      ),
    ).rejects.toThrow("is not trusted yet");

    const trusted = await w.controller.trustProjectError.run(
      { params: { projectId: w.projectId, errorId: first.id } },
      { user: w.owner },
    );
    expect(trusted.trustedBy).toBe(w.owner.id);

    const after = await w.controller.listProjectErrors.run(
      { params: { projectId: w.projectId }, query: {} },
      { user: job },
    );
    expect(after.items.map((it) => it.message)).toEqual(["first"]);
    expect(after.items[0]?.trustedAt).toBe(trusted.trustedAt);
    expect(after.awaitingTrust).toBe(1);
  });

  it("refuses an API key, a job key and an MCP token: a person trusts, never a machine", async ({
    expect,
  }) => {
    await report(w, "boom");
    const [row] = await w.repos.errors.findMany({});
    if (!row) throw new Error("no group");
    for (const credential of [
      { type: "api-key", id: crypto.randomUUID() },
      { type: "oauth", clientId: "mcp-client" },
    ]) {
      await expect(
        w.controller.trustProjectError.run(
          { params: { projectId: w.projectId, errorId: row.id } },
          { user: { ...w.owner, credential } as UserAccountToken },
        ),
      ).rejects.toThrow(/signed-in session/);
    }
    const unchanged = await w.repos.errors.getOne({
      where: { id: { eq: row.id } },
    });
    expect(unchanged.trustedAt).toBeFalsy();
  });

  it("keeps a group's trust when it is reported again, and a new group starts untrusted", async ({
    expect,
  }) => {
    await report(w, "boom");
    const [row] = await w.repos.errors.findMany({});
    if (!row) throw new Error("no group");
    await w.controller.trustProjectError.run(
      { params: { projectId: w.projectId, errorId: row.id } },
      { user: w.owner },
    );
    await report(w, "boom");
    await report(w, "another");
    const again = await w.repos.errors.getOne({
      where: { id: { eq: row.id } },
    });
    expect(again.trustedAt).toBeTruthy();
    expect(again.count).toBe(2);
    const fresh = await w.repos.errors.findMany({
      where: { message: { eq: "another" } },
    });
    expect(fresh[0]?.trustedAt).toBeFalsy();
  });

  it("trusts a server group on arrival, naming no member, and lists it to a job key", async ({
    expect,
  }) => {
    await report(w, "crash", "server");
    await report(w, "click", "client");

    const crash = await group(w, "crash");
    expect(crash.trustedAt).toBeTruthy();
    expect(crash.trustedBy).toBeFalsy();
    expect((await group(w, "click")).trustedAt).toBeFalsy();

    const job = await asJob(w);
    const list = await w.controller.listProjectErrors.run(
      { params: { projectId: w.projectId }, query: {} },
      { user: job },
    );
    expect(list.items.map((it) => it.message)).toEqual(["crash"]);
    expect(list.items[0]?.trustedBy).toBeUndefined();
    expect(list.awaitingTrust).toBe(1);
  });

  it("withdraws a group's trust, from a session only, and keeps it withdrawn when reported again", async ({
    expect,
  }) => {
    await report(w, "crash", "server");
    const crash = await group(w, "crash");

    for (const credential of [
      { type: "api-key", id: crypto.randomUUID() },
      { type: "oauth", clientId: "mcp-client" },
    ]) {
      await expect(
        w.controller.untrustProjectError.run(
          { params: { projectId: w.projectId, errorId: crash.id } },
          { user: { ...w.owner, credential } as UserAccountToken },
        ),
      ).rejects.toThrow(/signed-in session/);
    }
    expect((await group(w, "crash")).trustedAt).toBeTruthy();

    await w.controller.untrustProjectError.run(
      { params: { projectId: w.projectId, errorId: crash.id } },
      { user: w.owner },
    );
    await report(w, "crash", "server");
    const again = await group(w, "crash");
    expect(again.trustedAt).toBeFalsy();
    expect(again.trustedBy).toBeFalsy();
    expect(again.count).toBe(2);

    const job = await asJob(w);
    const list = await w.controller.listProjectErrors.run(
      { params: { projectId: w.projectId }, query: {} },
      { user: job },
    );
    expect(list.items).toEqual([]);
    expect(list.awaitingTrust).toBe(1);

    // A member may trust it again, by name this time.
    const trusted = await w.controller.trustProjectError.run(
      { params: { projectId: w.projectId, errorId: crash.id } },
      { user: w.owner },
    );
    expect(trusted.trustedBy).toBe(w.owner.id);
  });

  it("trusts a selection in bulk: only its open untrusted groups, one event and thread line each", async ({
    expect,
  }) => {
    await report(w, "one");
    await report(w, "two");
    await report(w, "done");
    await report(w, "crash", "server");
    const one = await group(w, "one");
    const two = await group(w, "two");
    const done = await group(w, "done");
    const crash = await group(w, "crash");
    await w.controller.resolveProjectError.run(
      { params: { projectId: w.projectId, errorId: done.id } },
      { user: w.owner },
    );

    // A key is refused, whatever the selection: a person trusts.
    const job = await asJob(w);
    for (const user of [
      job,
      {
        ...w.owner,
        credential: { type: "oauth", clientId: "mcp-client" },
      } as UserAccountToken,
    ]) {
      await expect(
        w.controller.trustProjectErrors.run(
          {
            params: { projectId: w.projectId },
            body: { ids: [one.id, two.id] },
          },
          { user },
        ),
      ).rejects.toThrow(/signed-in session/);
    }
    expect((await group(w, "one")).trustedAt).toBeFalsy();

    // A mixed selection: resolved and already trusted groups are skipped.
    const res = await w.controller.trustProjectErrors.run(
      {
        params: { projectId: w.projectId },
        body: { ids: [one.id, two.id, done.id, crash.id] },
      },
      { user: w.owner },
    );
    expect(res.trusted).toBe(2);
    expect((await group(w, "one")).trustedBy).toBe(w.owner.id);
    expect((await group(w, "two")).trustedBy).toBe(w.owner.id);
    expect((await group(w, "done")).trustedAt).toBeFalsy();
    expect((await group(w, "crash")).trustedBy).toBeFalsy();

    const list = await w.controller.listProjectErrors.run(
      { params: { projectId: w.projectId }, query: {} },
      { user: job },
    );
    expect(list.items.map((it) => it.message).sort()).toEqual([
      "crash",
      "one",
      "two",
    ]);

    // One `error.trusted` and one thread line per group it trusted.
    for (const row of [one, two]) {
      const lines = await w.repos.threadLines.findMany({
        where: { projectErrorId: { eq: row.id } },
      });
      expect(lines.map((l) => l.kind)).toEqual(["trusted"]);
      const events = await w.repos.projectEvents.findMany({
        where: {
          name: { eq: "error.trusted" },
          subjectId: { eq: String(row.id) },
        },
      });
      expect(events).toHaveLength(1);
    }
  });

  it("withdraws trust in bulk, from a session only, skipping groups not trusted", async ({
    expect,
  }) => {
    await report(w, "crash", "server");
    await report(w, "click");
    const crash = await group(w, "crash");
    const click = await group(w, "click");
    const body = { ids: [crash.id, click.id] };

    await expect(
      w.controller.untrustProjectErrors.run(
        { params: { projectId: w.projectId }, body },
        { user: await asJob(w) },
      ),
    ).rejects.toThrow(/signed-in session/);
    expect((await group(w, "crash")).trustedAt).toBeTruthy();

    const res = await w.controller.untrustProjectErrors.run(
      { params: { projectId: w.projectId }, body },
      { user: w.owner },
    );
    expect(res.untrusted).toBe(1);
    expect((await group(w, "crash")).trustedAt).toBeFalsy();
  });

  it("trusts and untrusts more than 10 groups with no query repeated per group (#Q6137)", async ({
    expect,
  }) => {
    for (let i = 0; i < 12; i++) await report(w, `bulk-${i}`);
    const ids = (await w.repos.errors.findMany({})).map((row) => row.id);
    expect(ids).toHaveLength(12);
    const violations = w.alepha.inject(RuntimeViolationRecorder);
    const input = { params: { projectId: w.projectId }, body: { ids } };
    const lines = async (kind: "trusted" | "untrusted") =>
      (await w.repos.threadLines.findMany({ where: { kind: { eq: kind } } }))
        .map((line) => line.projectErrorId)
        .sort((a, b) => a - b);
    const events = async () =>
      (
        await w.repos.projectEvents.findMany({
          where: { name: { eq: "error.trusted" } },
        })
      )
        .map((event) => Number(event.subjectId))
        .sort((a, b) => a - b);

    violations.clear();
    const trusted = await w.controller.trustProjectErrors.fetch(input, {
      user: w.owner,
    });
    violations.expectNone("db.repeated-query");
    expect(trusted.data.trusted).toBe(12);
    expect(await lines("trusted")).toEqual(ids);
    expect(await events()).toEqual(ids);

    violations.clear();
    const untrusted = await w.controller.untrustProjectErrors.fetch(input, {
      user: w.owner,
    });
    violations.expectNone("db.repeated-query");
    expect(untrusted.data.untrusted).toBe(12);
    expect(await lines("untrusted")).toEqual(ids);
    const rows = await w.repos.errors.findMany({});
    expect(rows.every((row) => !row.trustedAt && !row.trustedBy)).toBe(true);
  });

  it("gives a group somebody else trusted in the meantime no second event nor thread line, and does not count it", async ({
    expect,
  }) => {
    await report(w, "mine");
    await report(w, "theirs");
    // Read before the other member's trust, as the bulk action reads them.
    const selection = [await group(w, "mine"), await group(w, "theirs")];
    const other = await w.alepha.inject(DeployTestEntities).users.create({});
    const service = w.alepha.inject(ErrorTrustEvents);
    const at = "2026-12-22T18:00:00.000Z";
    await service.trust(selection[1]!, other.id, at);

    expect(await service.trustMany(selection, w.owner.id, at)).toBe(1);

    expect((await group(w, "mine")).trustedBy).toBe(w.owner.id);
    expect((await group(w, "theirs")).trustedBy).toBe(other.id);
    for (const row of selection) {
      expect(
        await w.repos.threadLines.findMany({
          where: { projectErrorId: { eq: row.id } },
        }),
      ).toHaveLength(1);
      expect(
        await w.repos.projectEvents.findMany({
          where: {
            name: { eq: "error.trusted" },
            subjectId: { eq: String(row.id) },
          },
        }),
      ).toHaveLength(1);
    }
  });

  it("leaves an uptime outage untrusted: its error text comes from the monitored URL", async ({
    expect,
  }) => {
    await w.alepha.inject(UptimeErrorService).handle({
      kind: "opened",
      monitor: {
        id: crypto.randomUUID(),
        projectId: w.projectId,
        name: "Home",
        target: "https://acme.example/",
      },
      incident: {
        cause: "status",
        lastError: "HTTP 500",
        startedAt: new Date().toISOString(),
      },
    } as never);
    const [row] = await w.repos.errors.findMany({
      where: { name: { eq: "UptimeOutage" } },
    });
    expect(row?.origin).toBe("server");
    expect(row?.trustedAt).toBeFalsy();
  });

  it("filters by trusted and untrusted for members while preserving the agent trust gate (#Q5585)", async ({
    expect,
  }) => {
    await report(w, "server-crash", "server");
    await report(w, "client-untrusted", "client");
    await report(w, "client-trusted", "client");

    const clientTrusted = await group(w, "client-trusted");
    await w.controller.trustProjectError.run(
      { params: { projectId: w.projectId, errorId: clientTrusted.id } },
      { user: w.owner },
    );

    const all = await w.controller.listProjectErrors.run(
      { params: { projectId: w.projectId }, query: {} },
      { user: w.owner },
    );
    expect(all.items.map((it) => it.message).sort()).toEqual([
      "client-trusted",
      "client-untrusted",
      "server-crash",
    ]);
    expect(all.total).toBe(3);

    const trustedOnly = await w.controller.listProjectErrors.run(
      { params: { projectId: w.projectId }, query: { trusted: "trusted" } },
      { user: w.owner },
    );
    expect(trustedOnly.items.map((it) => it.message).sort()).toEqual([
      "client-trusted",
      "server-crash",
    ]);
    expect(trustedOnly.total).toBe(2);

    const untrustedOnly = await w.controller.listProjectErrors.run(
      { params: { projectId: w.projectId }, query: { trusted: "untrusted" } },
      { user: w.owner },
    );
    expect(untrustedOnly.items.map((it) => it.message)).toEqual([
      "client-untrusted",
    ]);
    expect(untrustedOnly.total).toBe(1);

    // Security invariant: an agent cannot read untrusted groups even by
    // explicitly requesting `trusted: "untrusted"`.
    const job = await asJob(w);
    const agentTrusted = await w.controller.listProjectErrors.run(
      { params: { projectId: w.projectId }, query: { trusted: "trusted" } },
      { user: job },
    );
    expect(agentTrusted.items.map((it) => it.message).sort()).toEqual([
      "client-trusted",
      "server-crash",
    ]);
    expect(agentTrusted.total).toBe(2);

    const agentUntrusted = await w.controller.listProjectErrors.run(
      { params: { projectId: w.projectId }, query: { trusted: "untrusted" } },
      { user: job },
    );
    expect(agentUntrusted.items).toEqual([]);
    expect(agentUntrusted.total).toBe(0);
    expect(agentUntrusted.awaitingTrust).toBe(1);
  });
});
