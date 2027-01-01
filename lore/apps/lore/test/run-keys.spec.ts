import { JobKeyService, RunKeyService } from "@lore/core/api";
import { jobKeys } from "@lore/core/schemas";
import { CoreTestEntities, createTestProject } from "@lore/core/testing";
import { artifacts } from "@lore/ship/schemas";
import { Alepha } from "alepha";
import { ApiKeyService, apiKeyEntity } from "alepha/api/keys";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { AlephaMcp } from "alepha/mcp";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer, NodeHttpServerProvider } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import { bootLore } from "./fixtures/bootLore.ts";

class Rows {
  keys = $repository(jobKeys);
  apiKeys = $repository(apiKeyEntity);
  artifacts = $repository(artifacts);
}

/**
 * The run key (#Q5852): the API credential of a protected CI job or a
 * prompt run. Its owner reaches two projects here, so every refusal below is
 * the key's own pin, default-deny or scope, never the owner's rank.
 */
const setup = async () => {
  const alepha = Alepha.create({
    env: { LOG_LEVEL: "error", SERVER_PORT: 0, DATABASE_URL: ":memory:" },
  });
  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  alepha.with(AlephaMcp);
  bootLore(alepha, ["api", "mcp"]);
  alepha.inject(CoreTestEntities);
  const rows = alepha.inject(Rows);
  await alepha.start();
  const acme = await createTestProject(alepha, { title: "Acme" });
  const other = await createTestProject(alepha, {
    title: "Other",
    createdBy: acme.createdBy,
  });
  const jobId = crypto.randomUUID();
  const token = await alepha.inject(RunKeyService).mint({
    id: jobId,
    projectId: acme.id,
    kind: "ci",
    status: "running",
    startedBy: acme.createdBy,
    queuedAt: new Date().toISOString(),
    input: { timeoutSeconds: 600 },
  } as never);
  const base = alepha.inject(NodeHttpServerProvider).hostname;
  const call = (
    path: string,
    options: { method?: string; body?: unknown; key?: string } = {},
  ) =>
    fetch(`${base}${path}`, {
      method: options.method ?? "GET",
      headers: {
        authorization: `Bearer ${options.key ?? token}`,
        ...(options.body ? { "content-type": "application/json" } : {}),
      },
      ...(options.body ? { body: JSON.stringify(options.body) } : {}),
    });
  const mcp = async (name: string, args: Record<string, unknown>) => {
    const response = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    });
    const data = (await response.json()) as {
      result?: { isError?: boolean; content?: Array<{ text: string }> };
      error?: { message: string };
    };
    return {
      refused: !!data.error || data.result?.isError === true,
      text: data.error?.message ?? data.result?.content?.[0]?.text ?? "",
    };
  };
  return { alepha, rows, acme, other, jobId, token, call, mcp };
};

describe("the run key", () => {
  let w: Awaited<ReturnType<typeof setup>>;
  beforeEach(async () => {
    w = await setup();
  });
  afterEach(async () => {
    await w.alepha.stop();
  });

  it("is an ak_lorerun_ api key with its scope, and a run row pinned to its project", async ({
    expect,
  }) => {
    expect(w.token).toMatch(/^ak_lorerun_/);
    const [row] = await w.rows.keys.findMany({
      where: { jobId: { eq: w.jobId } },
    });
    expect(row).toMatchObject({
      kind: "run",
      projectId: w.acme.id,
      userId: w.acme.createdBy,
    });
    const apiKey = await w.rows.apiKeys.findById(row!.apiKeyId);
    expect([...(apiKey?.permissions ?? [])].sort()).toEqual(
      [...RunKeyService.PERMISSIONS].sort(),
    );
  });

  it("reaches its own project's artifacts, and its project by slug", async ({
    expect,
  }) => {
    const artifacts = await w.call(`/api/projects/${w.acme.id}/artifacts`);
    expect(artifacts.status).toBe(200);
    const bySlug = await w.call(`/api/projects/by-slug/${w.acme.slug}`);
    expect(bySlug.status).toBe(200);
  });

  it("is refused on another project its owner reaches", async ({ expect }) => {
    const artifacts = await w.call(`/api/projects/${w.other.id}/artifacts`);
    expect(artifacts.status).toBe(403);
    expect(await artifacts.text()).toContain(
      `This run belongs to project ${w.acme.id}`,
    );
    const bySlug = await w.call(`/api/projects/by-slug/${w.other.slug}`);
    expect(bySlug.status).toBe(403);
  });

  it("is refused on a route that resolves no project, its scope allowing it or not", async ({
    expect,
  }) => {
    // `project:read` is in its scope: refused for resolving no project.
    const home = await w.call("/api/getHomeOverview");
    expect(home.status).toBe(403);
    expect(await home.text()).toContain(
      "A run key reaches its own project's routes only",
    );
    const leave = await w.call(`/api/leaveProject/${w.acme.id}`, {
      method: "POST",
    });
    expect(leave.status).toBe(403);
    // It never mints another key.
    const minted = await w.call("/api/api-keys", {
      method: "POST",
      body: { name: "escape" },
    });
    expect(minted.status).toBe(403);

    // The owner's own key is not a run key: the same route answers.
    const own = await w.alepha.inject(ApiKeyService).create({
      userId: w.acme.createdBy,
      name: "laptop",
      roles: ["user"],
    });
    const mine = await w.call("/api/getHomeOverview", { key: own.token });
    expect(mine.status).toBe(200);
  });

  it("is refused on a project-less action batched after one its gate passed", async ({
    expect,
  }) => {
    const batch = await w.call("/api/_batch", {
      method: "POST",
      body: [
        { action: "getProjectBySlug", params: { slug: w.acme.slug } },
        { action: "getHomeOverview" },
      ],
    });
    const entries = (await batch.json()) as Array<{
      action: string;
      status: number;
    }>;
    expect(entries.map((it) => [it.action, it.status])).toEqual([
      ["getProjectBySlug", 200],
      ["getHomeOverview", 403],
    ]);
  });

  it("holds to its scope inside its own project", async ({ expect }) => {
    // `area:read` is not in a run key's scope.
    const areas = await w.call(`/api/getAreas/${w.acme.id}`);
    expect(areas.status).toBe(403);
  });

  it("reads its own project's stacks, and no other project's (#Q6802)", async ({
    expect,
  }) => {
    const stacks = await w.call(`/api/projects/${w.acme.id}/stacks`);
    expect(stacks.status).toBe(200);
    const other = await w.call(`/api/projects/${w.other.id}/stacks`);
    expect(other.status).toBe(403);
    expect(await other.text()).toContain(
      `This run belongs to project ${w.acme.id}`,
    );
  });

  it("reads stacks in a CI job only, never in an agent job or a dry run (#Q6802)", ({
    expect,
  }) => {
    expect(RunKeyService.PERMISSIONS).toContain("app:read");
    expect(RunKeyService.AGENT_PERMISSIONS).not.toContain("app:read");
    expect(RunKeyService.REHEARSAL_PERMISSIONS).not.toContain("app:read");
  });

  it("reaches no git route", async ({ expect }) => {
    const git = await fetch(
      `${w.alepha.inject(NodeHttpServerProvider).hostname}/${w.acme.slug}.git/info/refs?service=git-upload-pack`,
      {
        headers: {
          authorization: `Basic ${btoa(`x-lore-token:${w.token}`)}`,
        },
      },
    );
    expect(git.status).toBe(403);
    expect(await git.text()).toContain(
      "A run key reaches Lore's API and MCP only",
    );
  });

  it("is pinned on MCP, and refused on a tool that names no project", async ({
    expect,
  }) => {
    const own = await w.mcp("artifact_list", { project: w.acme.id });
    expect(own.text).toContain('"artifacts":[]');
    expect(own.refused).toBe(false);
    const other = await w.mcp("artifact_list", { project: w.other.id });
    expect(other.refused).toBe(true);
    expect(other.text).toContain(`This run belongs to project ${w.acme.id}`);
    const list = await w.mcp("project_list", {});
    expect(list.refused).toBe(true);
    expect(list.text).toContain("names no project");
  });

  it("never deletes a build, over the API or MCP, though its owner may (#Q6452)", async ({
    expect,
  }) => {
    expect(RunKeyService.PERMISSIONS).not.toContain("artifact:delete");
    const row = await w.rows.artifacts.create({
      projectId: w.acme.id,
      app: "web",
      tag: "1.2.3",
      runtime: "node",
      format: "image",
      reference: "ghcr.io/acme/web:1.2.3",
      sha256: "a".repeat(64),
    });

    const api = await w.call(`/api/projects/${w.acme.id}/artifacts/${row.id}`, {
      method: "DELETE",
    });
    expect(api.status).toBe(403);
    const mcp = await w.mcp("artifact_delete", {
      project: w.acme.id,
      app: "web",
      tag: "1.2.3",
      confirm: true,
    });
    expect(mcp.refused).toBe(true);
    expect(mcp.text).toContain("An agent job cannot delete a build");
    expect(await w.rows.artifacts.findMany({})).toHaveLength(1);
  });

  it("stops working once its job's keys are revoked", async ({ expect }) => {
    await w.alepha.inject(JobKeyService).revoke(w.jobId);
    const artifacts = await w.call(`/api/projects/${w.acme.id}/artifacts`);
    expect(artifacts.status).toBe(401);
  });
});
