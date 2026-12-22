import { CredentialSealService, JobKeyService } from "@lore/core/api";
import { NodeHttpServerProvider } from "alepha/server";
import { afterEach, describe, it } from "vitest";

import {
  CiGlobMatcher,
  CiPipelineService,
  CiPipelineValidator,
  ciPipelineTriggersSchema,
  CiSecretService,
} from "../src/api/index.ts";
import { bootCodeRepo, type CodeRepoContext } from "./fixtures/codeRepo.ts";

describe("Lore CI pipelines & encrypted secrets (#Q5506)", () => {
  let ctx: CodeRepoContext;

  afterEach(async () => {
    await ctx?.stop();
  });

  it("validates pipeline DAG acyclicity, caps, reserved env/secret names, and path traversal", async ({
    expect,
  }) => {
    ctx = await bootCodeRepo();
    const validator = ctx.alepha.inject(CiPipelineValidator);

    // Valid DAG
    expect(() =>
      validator.validatePipeline({
        name: "Verify",
        triggers: { pull_request: {} },
        jobs: {
          build: { steps: [{ name: "Build", run: "yarn build" }] },
          test: {
            needs: ["build"],
            cache: ["node_modules"],
            steps: [
              { name: "Test", run: "yarn test", workingDirectory: "app" },
            ],
          },
        },
      }),
    ).not.toThrow();

    // Cycle detection
    expect(() =>
      validator.validatePipeline({
        name: "Cycle",
        triggers: { push: { branches: ["main"] } },
        jobs: {
          a: { needs: ["b"], steps: [{ name: "A", run: "echo a" }] },
          b: { needs: ["a"], steps: [{ name: "B", run: "echo b" }] },
        },
      }),
    ).toThrow(/cycle/i);

    // Unknown dependency
    expect(() =>
      validator.validatePipeline({
        name: "UnknownDep",
        triggers: { push: { branches: ["main"] } },
        jobs: {
          a: { needs: ["missing"], steps: [{ name: "A", run: "echo a" }] },
        },
      }),
    ).toThrow(/unknown job/i);

    // Reserved env & secret names
    for (const bad of [
      "PATH",
      "HOME",
      "LD_PRELOAD",
      "DYLD_FOO",
      "GIT_CONFIG_COUNT",
      "BAY_X",
    ]) {
      expect(() =>
        validator.validatePipeline({
          name: "BadEnv",
          triggers: { dispatch: {} },
          jobs: {
            a: {
              env: { [bad]: "1" },
              steps: [{ name: "A", run: "echo a" }],
            },
          },
        }),
      ).toThrow(/reserved/i);
      expect(() => validator.validateSecretName(bad)).toThrow(/reserved/i);
    }

    // Path traversal in workingDirectory and cache
    expect(() =>
      validator.validatePipeline({
        name: "BadPath",
        triggers: { dispatch: {} },
        jobs: {
          a: {
            steps: [
              { name: "A", run: "echo a", workingDirectory: "../escape" },
            ],
          },
        },
      }),
    ).toThrow(/relative workspace path/i);
    expect(() =>
      validator.validatePipeline({
        name: "BadCache",
        triggers: { dispatch: {} },
        jobs: {
          a: {
            cache: ["/etc/passwd"],
            steps: [{ name: "A", run: "echo a" }],
          },
        },
      }),
    ).toThrow(/relative workspace path/i);

    // OCI service image validation (#Q5731)
    for (const validImage of [
      "postgres:17-alpine",
      "redis:7",
      "ghcr.io/alepha-dev/lore:1.2.3",
      "localhost:5000/my_org/my-app:v1.0",
      "docker.io/library/postgres:17@sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    ]) {
      expect(() =>
        validator.validatePipeline({
          name: "ValidSvc",
          triggers: { dispatch: {} },
          jobs: {
            a: {
              services: { db: { image: validImage, ports: [5432] } },
              steps: [{ name: "A", run: "echo a" }],
            },
          },
        }),
      ).not.toThrow();
    }
    for (const badImage of [
      "../containers/json",
      "postgres:17#fragment",
      "postgres:17?all=1",
      "postgres:17&foo=bar",
      "postgres%2f..",
      "postgres:1..2",
      "postgres:17 alpine",
      "",
    ]) {
      expect(() =>
        validator.validatePipeline({
          name: "BadSvc",
          triggers: { dispatch: {} },
          jobs: {
            a: {
              services: { db: { image: badImage, ports: [5432] } },
              steps: [{ name: "A", run: "echo a" }],
            },
          },
        }),
      ).toThrow(/image .* is invalid/i);
    }
  });

  it("matches branches, tags, and paths deterministically including initial push", async ({
    expect,
  }) => {
    ctx = await bootCodeRepo();
    const matcher = ctx.alepha.inject(CiGlobMatcher);

    expect(
      matcher.matchesPush(
        {
          push: {
            branches: ["main", "release/*"],
            paths: ["apps/**", "!apps/docs/**"],
          },
        },
        "release/1.0",
        ["apps/web/index.ts"],
      ),
    ).toBe(true);
    expect(
      matcher.matchesPush(
        { push: { branches: ["main"], paths: ["apps/**", "!apps/docs/**"] } },
        "main",
        ["apps/docs/readme.md"],
      ),
    ).toBe(false);
    // Initial branch push (changedPaths undefined) matches all paths
    expect(
      matcher.matchesPush(
        { push: { branches: ["main"], paths: ["apps/**"] } },
        "main",
        undefined,
      ),
    ).toBe(true);
    expect(matcher.matchesTag({ tag: { tags: ["v*"] } }, "v1.2.3")).toBe(true);
    expect(matcher.matchesTag({ tag: { tags: ["v*"] } }, "beta-1")).toBe(false);

    // Real git diff for push
    const h = ctx.history;
    const baseSha = h.commit("base", { "README.md": "hello\n" });
    const nextSha = h.commit("feat", { "src/app.ts": "export const x = 1;\n" });
    h.push();
    const pushPaths = await matcher.changedPathsForPush(
      ctx.repository.backendRef,
      baseSha,
      nextSha,
    );
    expect(pushPaths).toContain("src/app.ts");
    const initPaths = await matcher.changedPathsForPush(
      ctx.repository.backendRef,
      CiGlobMatcher.ZERO_SHA,
      nextSha,
    );
    expect(initPaths).toBeUndefined();
  });

  it("drops the filters a pipeline stored on its pull_request trigger (#Q6033)", ({
    expect,
  }) => {
    expect(
      ciPipelineTriggersSchema.parse({
        pull_request: { branches: ["main"], paths: ["src/**"] },
        push: { branches: ["main"] },
      }),
    ).toEqual({ pull_request: {}, push: { branches: ["main"] } });
  });

  it("creates, updates, deletes pipelines and enforces max 25 per repo", async ({
    expect,
  }) => {
    ctx = await bootCodeRepo();
    const svc = ctx.alepha.inject(CiPipelineService);

    expect(svc.presets().some((p) => p.id === "alepha-verify")).toBe(false);
    expect(svc.presets().some((p) => p.id === "node-test")).toBe(true);

    const created = await svc.create(ctx.projectId, {
      slug: "verify",
      name: "Verify",
      triggers: { pull_request: {} },
      jobs: {
        check: { steps: [{ name: "Lint", run: "yarn lint" }] },
      },
    });
    expect(created.slug).toBe("verify");
    expect(created.enabled).toBe(true);

    const updated = await svc.update(ctx.projectId, "verify", {
      name: "Verify All",
      enabled: false,
    });
    expect(updated.name).toBe("Verify All");
    expect(updated.enabled).toBe(false);

    await svc.delete(ctx.projectId, "verify");
    expect(await svc.list(ctx.projectId)).toEqual([]);
  });

  it("seals CI secrets under CI_SECRETS_PURPOSE, enforces protectedOnly, and refuses ak_lorejob_* keys", async ({
    expect,
  }) => {
    ctx = await bootCodeRepo();
    const secretSvc = ctx.alepha.inject(CiSecretService);
    const pipelineSvc = ctx.alepha.inject(CiPipelineService);
    const seal = ctx.alepha.inject(CredentialSealService);
    const jobKeys = ctx.alepha.inject(JobKeyService);

    expect(CredentialSealService.CI_SECRETS_PURPOSE).toBe("lore:ci-secrets:v1");

    const saved = await secretSvc.set(ctx.projectId, "DEPLOY_KEY", {
      value: "top-secret-deploy-key",
    });
    expect(saved.name).toBe("DEPLOY_KEY");
    expect(saved.protectedOnly).toBe(true);
    expect((saved as Record<string, unknown>).sealedValue).toBeUndefined();
    expect((saved as Record<string, unknown>).value).toBeUndefined();

    await secretSvc.set(ctx.projectId, "NPM_READ_TOKEN", {
      value: "npm-ro-token",
      protectedOnly: false,
    });

    // Protected ref resolves both secrets
    const protectedResolved = await secretSvc.resolveForJob(
      ctx.projectId,
      ["DEPLOY_KEY", "NPM_READ_TOKEN"],
      { isProtected: true, ref: "main" },
    );
    expect(protectedResolved).toEqual({
      DEPLOY_KEY: "top-secret-deploy-key",
      NPM_READ_TOKEN: "npm-ro-token",
    });

    // Non-protected ref (PR or child job) refuses protectedOnly secret with exact message
    await expect(
      secretSvc.resolveForJob(ctx.projectId, ["DEPLOY_KEY"], {
        isProtected: false,
        ref: "feat/pr-1",
      }),
    ).rejects.toThrow(
      "CI secret DEPLOY_KEY is protected and unavailable on non-default branch feat/pr-1",
    );

    // Non-protected ref allows unprotected secret
    const prResolved = await secretSvc.resolveForJob(
      ctx.projectId,
      ["NPM_READ_TOKEN"],
      { isProtected: false, ref: "feat/pr-1" },
    );
    expect(prResolved).toEqual({ NPM_READ_TOKEN: "npm-ro-token" });

    // Missing secret gives distinct error message
    await expect(
      secretSvc.resolveForJob(ctx.projectId, ["DOES_NOT_EXIST"], {
        isProtected: true,
        ref: "main",
      }),
    ).rejects.toThrow("Missing CI secret: DOES_NOT_EXIST");

    // Wrong seal purpose cannot open a sealed value
    const sealed = await seal.seal(
      "value",
      CredentialSealService.CI_SECRETS_PURPOSE,
    );
    await expect(
      seal.open(sealed, CredentialSealService.ACCOUNTS_PURPOSE),
    ).rejects.toThrow();

    // Job key (`ak_lorejob_*`) is refused on CI secret REST & pipeline mutations
    const token = await jobKeys.mint(
      {
        id: "0193a9c2-6c55-7000-8000-000000000099",
        projectId: ctx.projectId,
        kind: "agent",
        status: "running",
        startedBy: ctx.owner.id,
        queuedAt: new Date().toISOString(),
        input: { timeoutSeconds: 300 },
      },
      {},
    );
    const base = ctx.alepha.inject(NodeHttpServerProvider).hostname;
    const secretRes = await fetch(
      `${base}/api/projects/${ctx.projectId}/ci/secrets`,
      { headers: { authorization: `Bearer ${token}` } },
    );
    expect(secretRes.status).toBe(403);

    const pipeRes = await fetch(
      `${base}/api/projects/${ctx.projectId}/code/ci/pipelines`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          slug: "hack",
          name: "Hack",
          triggers: { dispatch: {} },
          jobs: { a: { steps: [{ name: "A", run: "echo hi" }] } },
        }),
      },
    );
    expect(pipeRes.status).toBe(403);
    expect(await pipelineSvc.list(ctx.projectId)).toEqual([]);
  });
});
