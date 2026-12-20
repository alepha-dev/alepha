import { describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Alepha } from "alepha";

import { ConfigStore } from "../src/config/ConfigStore.ts";
import {
  type JobGitHub,
  JobSpecError,
  parseJobSpec,
} from "../src/helpers/jobSpec.ts";
import { GitCredentials } from "../src/runners/GitCredentials.ts";
import { ProcessRunner } from "../src/runners/ProcessRunner.ts";

describe("Bay runners Lore Git support (#Q5378)", () => {
  const baseSpec = (overrides: Record<string, unknown> = {}) => ({
    kind: "agent",
    agent: "claude",
    project: "demo",
    workspace: "default",
    key: "ak_lorejob_1234567890abcdef",
    mcpUrl: "http://localhost:4312/mcp",
    prompt: "Work #Q1",
    timeoutSeconds: 600,
    source: {
      mode: "write",
      repository: "http://localhost:4312/demo/app.git",
      branch: "main",
    },
    github: {
      provider: "lore",
      host: "localhost:4312",
      username: "lore-job",
      token: "lgt_eyJyZXBvSWQiOjF9.signature_abcdef1234567890",
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      botName: "Lore",
      botEmail: "lore@noreply.localhost",
    },
    ...overrides,
  });

  it("accepts provider: lore and same-origin http:// remote for local E2E", () => {
    const spec = parseJobSpec(baseSpec(), "http://localhost:4312");
    expect(spec.github?.provider).toBe("lore");
    expect(spec.source?.repository).toBe("http://localhost:4312/demo/app.git");
  });

  it("rejects unknown fields on github instead of silently dropping them (#Q5721)", () => {
    expect(() =>
      parseJobSpec(
        baseSpec({
          github: {
            provider: "lore",
            host: "localhost:4312",
            username: "lore-job",
            token: "lgt_eyJyZXBvSWQiOjF9.signature_abcdef1234567890",
            expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
            botName: "Lore",
            botEmail: "lore@noreply.localhost",
            extraField: "unexpected",
          },
        }),
        "http://localhost:4312",
      ),
    ).toThrow(/github has an unknown field "extraField"/);

    expect(() =>
      parseJobSpec(
        baseSpec({
          source: {
            mode: "write",
            repository: "https://github.com/acme/app",
            branch: "main",
          },
          github: {
            token: "ghs_1234567890abcdefghijkl",
            expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
            botName: "lore[bot]",
            botEmail: "123+lore[bot]@users.noreply.github.com",
            futureOption: true,
          },
        }),
        "https://lore.alepha.app",
      ),
    ).toThrow(/github has an unknown field "futureOption"/);

    expect(() =>
      parseJobSpec(
        baseSpec({
          source: {
            mode: "write",
            repository: "https://github.com/acme/app",
            branch: "main",
          },
          github: {
            token: "ghs_1234567890abcdefghijkl",
            expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
            botName: "lore[bot]",
            botEmail: "123+lore[bot]@users.noreply.github.com",
            host: "evil.example",
          },
        }),
        "https://lore.alepha.app",
      ),
    ).toThrow(/github\.host and github\.username require github\.provider/);
  });

  it("refuses cross-origin http:// repository URLs", () => {
    expect(() =>
      parseJobSpec(
        baseSpec({
          source: {
            mode: "write",
            repository: "http://evil.example.com/demo/app.git",
            branch: "main",
          },
        }),
        "http://localhost:4312",
      ),
    ).toThrow(JobSpecError);
  });

  it("accepts pull/<n>/head refs on Lore remotes (with lore token or same-origin loreUrl)", () => {
    const withToken = parseJobSpec(
      baseSpec({
        mcpUrl: "https://lore.alepha.app/mcp",
        source: {
          mode: "read",
          repository: "https://lore.alepha.app/demo/app.git",
          ref: "pull/17/head",
        },
        github: {
          provider: "lore",
          host: "lore.alepha.app",
          username: "lore-job",
          token: "lgt_eyJyZXBvSWQiOjF9.signature_abcdef1234567890",
          expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
          botName: "Lore",
          botEmail: "lore@noreply.lore.alepha.app",
        },
      }),
      "https://lore.alepha.app",
    );
    expect(withToken.source?.ref).toBe("pull/17/head");

    const sameOriginNoToken = parseJobSpec(
      baseSpec({
        source: {
          mode: "read",
          repository: "http://localhost:4312/demo/app.git",
          ref: "pull/23/head",
        },
        github: undefined,
      }),
      "http://localhost:4312",
    );
    expect(sameOriginNoToken.source?.ref).toBe("pull/23/head");

    expect(() =>
      parseJobSpec(
        baseSpec({
          mcpUrl: "https://lore.alepha.app/mcp",
          source: {
            mode: "read",
            repository: "https://gitlab.example.com/demo/app.git",
            ref: "pull/5/head",
          },
          github: undefined,
        }),
        "https://lore.alepha.app",
      ),
    ).toThrow(JobSpecError);
  });

  it("uses matching http:// or https:// scheme in GitCredentials.gitEnv and omits gh wrapper", async () => {
    const root = mkdtempSync(join(tmpdir(), "bay-lore-git-creds-"));
    try {
      const alepha = Alepha.create({ env: { LOG_LEVEL: "error" } });
      const configPath = join(root, "config.json");
      const config = alepha.inject(ConfigStore);
      await config.set(configPath, "runners:base", root);
      await config.load(configPath);
      const runner = alepha.inject(ProcessRunner);
      const user = {
        name: "self",
        uid: process.getuid?.() ?? 0,
        gid: process.getgid?.() ?? 0,
        home: root,
        asSelf: true,
      };
      const github: JobGitHub = {
        provider: "lore",
        host: "localhost:4312",
        username: "lore-job",
        token: "lgt_eyJyZXBvSWQiOjF9.signature_abcdef1234567890",
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        botName: "Lore",
        botEmail: "lore@noreply.localhost",
      };

      const httpCreds = await GitCredentials.prepare(
        runner,
        user,
        "job-http",
        github,
        { repository: "http://localhost:4312/demo/app.git" },
      );
      expect(httpCreds.gh).toBeUndefined();
      expect(httpCreds.gitEnv().GIT_CONFIG_KEY_0).toBe(
        "credential.http://localhost:4312.helper",
      );

      const httpsCreds = await GitCredentials.prepare(
        runner,
        user,
        "job-https",
        { ...github, host: "lore.alepha.app" },
        { repository: "https://lore.alepha.app/demo/app.git" },
      );
      expect(httpsCreds.gitEnv().GIT_CONFIG_KEY_0).toBe(
        "credential.https://lore.alepha.app.helper",
      );

      // Renewing with a fresh lore token validates and updates token cleanly.
      httpsCreds.renew({
        ...github,
        host: "lore.alepha.app",
        token: "lgt_eyJyZXBvSWQiOjF9.renewed_signature_123456",
      });
      await httpCreds.drop(runner);
      await httpsCreds.drop(runner);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
