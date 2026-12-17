import {
  eventSubscriptions,
  ProjectCapabilityController,
  ProjectController,
  ProjectEventDelivery,
  ProjectEvents,
  projectEvents,
} from "@lore/core/api";
import { PromptController } from "@lore/prompts/api";
import { SigilTokenService } from "@lore/ship/api";
import { sigils } from "@lore/ship/schemas";
import { Alepha, RuntimeRulesProvider, RuntimeViolationRecorder } from "alepha";
import { JobQueueProvider, jobExecutionEntity } from "alepha/api/jobs";
import { AlephaApiUsers, users } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity, type UserAccountToken } from "alepha/security";
import { AlephaServer, ServerProvider } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import { bootLore } from "./fixtures/bootLore.ts";

class SilentQueue extends JobQueueProvider {
  public override async dispatch() {}
  public override async dispatchMany() {}
}

class Repos {
  users = $repository(users);
  sigils = $repository(sigils);
  subscriptions = $repository(eventSubscriptions);
  events = $repository(projectEvents);
  executions = $repository(jobExecutionEntity);
}

/**
 * Regression guard for #Q5476: ingesting a full batch of new server errors
 * over `POST /sigils/ingest` with an `error.trusted` subscriber and a prompt
 * trigger must emit all `error.trusted` events and enqueue their delivery jobs
 * in bulk without tripping `db.repeated-query` or `db.too-many-queries`.
 */
describe("batched error.trusted on POST /sigils/ingest (#Q5476)", () => {
  let alepha: Alepha;
  let repos: Repos;
  let violations: RuntimeViolationRecorder;
  let owner: UserAccountToken;
  let projectId: number;

  beforeEach(async () => {
    alepha = Alepha.create({
      env: {
        LOG_LEVEL: "error",
        SERVER_PORT: 0,
        DATABASE_URL: ":memory:",
      },
    });
    alepha.with({ provide: JobQueueProvider, use: SilentQueue });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    bootLore(alepha, ["api"]);
    repos = alepha.inject(Repos);
    violations = alepha.inject(RuntimeViolationRecorder);
    alepha.inject(RuntimeRulesProvider).options.coldStart = false;
    await alepha.start();
    alepha.inject(DateTimeProvider).pause();

    const user = await repos.users.create({ roles: ["user"] });
    owner = { id: user.id, roles: ["user"] };
    const project = (
      await alepha
        .inject(ProjectController)
        .createProject.fetch({ body: { title: "Acme" } }, { user: owner })
    ).data;
    projectId = project.id;
    await alepha.inject(ProjectCapabilityController).setCapability.run(
      {
        params: { projectId, key: "ship" },
        body: { enabled: true, options: { track: true } },
      },
      { user: owner },
    );
    await alepha.inject(ProjectCapabilityController).setCapability.run(
      {
        params: { projectId, key: "prompts" },
        body: { enabled: true },
      },
      { user: owner },
    );
  });

  afterEach(async () => {
    await alepha.stop();
  });

  it("ingests 18 new server errors with a subscriber and prompt trigger with zero runtime violations", async ({
    expect,
  }) => {
    await alepha.inject(PromptController).createPrompt.run(
      {
        params: { projectId },
        body: {
          name: "error-triage",
          title: "Error triage",
          text: "Triage incoming trusted errors",
          on: "event:error.trusted",
          settleSeconds: 0,
        } as never,
      },
      { user: owner },
    );
    await repos.subscriptions.create({
      projectId,
      key: `member:${owner.id}:error.trusted`,
      memberId: owner.id,
      event: "error.trusted",
      channels: ["inapp"],
    });

    const minted = await alepha.inject(SigilTokenService).mint(projectId);
    await repos.sigils.create({
      projectId,
      name: "acme/production",
      tokenHash: minted.hash,
      tokenPrefix: minted.prefix,
      kinds: ["errors"],
    });

    const errors = Array.from({ length: 18 }, (_, i) => ({
      name: "TypeError",
      message: `boom ${i}`,
      stack: `TypeError: boom ${i}\n    at handler${i} (app.js:${i + 1}:1)`,
      sourceUrl: `/api/route-${i}`,
      origin: "server" as const,
    }));

    violations.clear();

    const hostname = alepha.inject(ServerProvider).hostname;
    const response = await fetch(`${hostname}/sigils/ingest`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${minted.token}`,
      },
      body: JSON.stringify({ errors }),
    });

    expect(response.status).toBe(204);
    violations.expectNone();

    const recorded = await repos.events.findMany({
      where: {
        projectId: { eq: projectId },
        name: { eq: "error.trusted" },
      },
    });
    expect(recorded).toHaveLength(18);

    const deliveries = await repos.executions.findMany({
      where: { jobName: { eq: ProjectEventDelivery.JOB } },
    });
    expect(deliveries).toHaveLength(18);
  });

  it("emitMany skips delivery jobs when nobody is subscribed or listening", async ({
    expect,
  }) => {
    const events = alepha.inject(ProjectEvents);
    const created = await events.emitMany([
      {
        projectId,
        name: "error.trusted",
        subjectId: 101,
        jobId: null,
        fields: {
          project: "Acme",
          title: "TypeError",
          error_id: 101,
          error_name: "TypeError",
          origin: "server",
          url: "/acme/errors/101",
        },
      },
      {
        projectId,
        name: "error.trusted",
        subjectId: 102,
        jobId: null,
        fields: {
          project: "Acme",
          title: "RangeError",
          error_id: 102,
          error_name: "RangeError",
          origin: "server",
          url: "/acme/errors/102",
        },
      },
    ]);

    expect(created).toHaveLength(2);
    const deliveries = await repos.executions.findMany({
      where: { jobName: { eq: ProjectEventDelivery.JOB } },
    });
    expect(deliveries).toHaveLength(0);
  });
});
