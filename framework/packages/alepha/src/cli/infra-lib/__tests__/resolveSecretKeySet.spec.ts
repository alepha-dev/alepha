import { Alepha } from "alepha";
import { EnvUtils } from "alepha/command";
import { FileSystemProvider, MemoryFileSystemProvider } from "alepha/system";
import { describe, it } from "vitest";

import {
  BAY_OWNED_SECRET_KEYS,
  EXCLUDED_SECRET_KEYS,
  resolveSecretKeySet,
  selectSecrets,
  undeclaredSecretKeys,
  undeclaredSecretsWarning,
} from "../secretKeys.ts";

describe("resolveSecretKeySet", () => {
  const setup = async (files: Record<string, string>) => {
    const alepha = Alepha.create().with({
      provide: FileSystemProvider,
      use: MemoryFileSystemProvider,
    });
    const fs = alepha.inject(MemoryFileSystemProvider);
    for (const [path, content] of Object.entries(files)) {
      await fs.writeFile(`/project/${path}`, content);
    }
    const resolve = (keys?: string[]) =>
      resolveSecretKeySet({
        fs,
        envUtils: alepha.inject(EnvUtils),
        root: "/project",
        env: "production",
        keys,
      });
    return { resolve };
  };

  const manifest = JSON.stringify({
    manifestVersion: 2,
    project: "fixture",
    runtimes: [{ runtime: "node" }],
    crons: [],
    resources: {
      hasDatabase: false,
      hasBucket: false,
      hasAnalytics: false,
      hasKV: false,
      hasQueue: false,
      hasCron: false,
      hasWebSocket: false,
    },
    secrets: [{ name: "APP_SECRET" }, { name: "STRIPE_KEY" }],
    variables: [{ name: "PUBLIC_FLAG" }],
  });

  it("uses the explicit override alone, ignoring the manifest and the files", async ({
    expect,
  }) => {
    const { resolve } = await setup({
      "dist/manifest.json": manifest,
      ".env.production": "FROM_FILE=1",
      ".env.production.local": "FROM_LOCAL=1",
    });

    const result = await resolve(["ONLY_THIS"]);

    expect(result.keys).toEqual(["ONLY_THIS"]);
    // The values are still the file's, for `selectSecrets` to read from.
    expect(result.envVars).toMatchObject({ FROM_FILE: "1" });
  });

  it("takes the manifest's declared keys, not the base file's", async ({
    expect,
  }) => {
    const { resolve } = await setup({
      "dist/manifest.json": manifest,
      ".env.production": "APP_SECRET=s3cret\nCLOUDFLARE_API_TOKEN=local-only",
    });

    const result = await resolve();

    // A local infra credential in the base file never joins the key set.
    expect(result.keys.sort()).toEqual([
      "APP_SECRET",
      "PUBLIC_FLAG",
      "STRIPE_KEY",
    ]);
    expect(result.envVars.APP_SECRET).toBe("s3cret");
  });

  it("falls back to the .env.<env> file's own keys when there is no manifest", async ({
    expect,
  }) => {
    const { resolve } = await setup({
      ".env.production": "APP_SECRET=s3cret\nOTHER=1",
    });

    const result = await resolve();

    expect(result.keys.sort()).toEqual(["APP_SECRET", "OTHER"]);
  });

  it("unions the .env.<env>.local keys with the manifest's", async ({
    expect,
  }) => {
    const { resolve } = await setup({
      "dist/manifest.json": manifest,
      ".env.production.local": "INJECTED_CONFIG=x",
    });

    const result = await resolve();

    expect(result.keys.sort()).toEqual([
      "APP_SECRET",
      "INJECTED_CONFIG",
      "PUBLIC_FLAG",
      "STRIPE_KEY",
    ]);
  });
});

describe("secrets of conditionally registered modules", () => {
  const setup = async (files: Record<string, string>) => {
    const alepha = Alepha.create().with({
      provide: FileSystemProvider,
      use: MemoryFileSystemProvider,
    });
    const fs = alepha.inject(MemoryFileSystemProvider);
    for (const [path, content] of Object.entries(files)) {
      await fs.writeFile(`/project/${path}`, content);
    }
    return {
      resolve: (options: {
        keys?: string[];
        extra?: string[];
        declaredKeys?: string[];
      }) =>
        resolveSecretKeySet({
          fs,
          envUtils: alepha.inject(EnvUtils),
          root: "/project",
          env: "production",
          ...options,
        }),
    };
  };

  // The build saw `APP_SECRET` only: `AlephaEmailSmtp` registers when
  // `EMAIL_HOST` is set, so its `EMAIL_*` keys never reached the manifest.
  const manifest = JSON.stringify({
    manifestVersion: 2,
    project: "fixture",
    runtimes: [{ runtime: "node" }],
    crons: [],
    resources: {
      hasDatabase: false,
      hasBucket: false,
      hasAnalytics: false,
      hasKV: false,
      hasQueue: false,
      hasCron: false,
      hasWebSocket: false,
    },
    secrets: [{ name: "APP_SECRET" }],
    variables: [],
  });
  const envFile = [
    "APP_SECRET=s3cret",
    "EMAIL_HOST=smtp.example.app",
    "EMAIL_PASS=hunter2",
    "EMAIL_EMPTY=",
    "DATABASE_URL=sqlite:///tmp/db",
    "VITE_PUBLIC_KEY=pk",
    "CLOUDFLARE_API_TOKEN=deploy-only",
  ].join("\n");

  it("warns about the keys a conditional module reads, by name only", async ({
    expect,
  }) => {
    const { resolve } = await setup({
      "dist/manifest.json": manifest,
      ".env.production": envFile,
    });
    const { keys, envVars } = await resolve({});
    const selection = selectSecrets({ keys, envVars });

    expect(Object.keys(selection.secrets)).toEqual(["APP_SECRET"]);
    // Not DATABASE_URL (platform-owned), not VITE_* (build-time), not
    // EMAIL_EMPTY (no value), not CLOUDFLARE_* (the deploy's own credential).
    expect(selection.undeclared).toEqual(["EMAIL_HOST", "EMAIL_PASS"]);

    const warning = undeclaredSecretsWarning(
      "production",
      selection.undeclared,
    );
    expect(warning).toContain("EMAIL_HOST, EMAIL_PASS");
    expect(warning).toContain("secrets: { extra:");
    expect(warning).not.toContain("hunter2");
    expect(warning).not.toContain("smtp.example.app");
  });

  it("adds secrets.extra to the manifest's keys, and stops warning", async ({
    expect,
  }) => {
    const { resolve } = await setup({
      "dist/manifest.json": manifest,
      ".env.production": envFile,
    });
    const { keys, envVars } = await resolve({
      extra: ["EMAIL_HOST", "EMAIL_PASS"],
    });
    const selection = selectSecrets({ keys, envVars });

    // Additive: APP_SECRET is still pushed.
    expect(Object.keys(selection.secrets).sort()).toEqual([
      "APP_SECRET",
      "EMAIL_HOST",
      "EMAIL_PASS",
    ]);
    expect(selection.undeclared).toEqual([]);
  });

  it("adds secrets.extra to an explicit secrets.keys too", async ({
    expect,
  }) => {
    const { resolve } = await setup({ ".env.production": envFile });
    const { keys } = await resolve({
      keys: ["APP_SECRET"],
      extra: ["EMAIL_HOST"],
    });
    expect(keys.sort()).toEqual(["APP_SECRET", "EMAIL_HOST"]);
  });

  it("uses the target's own exclusions", async ({ expect }) => {
    const { resolve } = await setup({
      "dist/manifest.json": manifest,
      ".env.production": `${envFile}\nSTORAGE_PATH=/data`,
    });
    const { keys, envVars } = await resolve({});

    expect(undeclaredSecretKeys({ keys, envVars })).toContain("STORAGE_PATH");
    expect(
      undeclaredSecretKeys({
        keys,
        envVars,
        excluded: new Set([...EXCLUDED_SECRET_KEYS, ...BAY_OWNED_SECRET_KEYS]),
      }),
    ).not.toContain("STORAGE_PATH");
  });

  it("reads the caller's declared keys when there is no manifest", async ({
    expect,
  }) => {
    const { resolve } = await setup({ ".env.production": envFile });
    const { keys, envVars } = await resolve({ declaredKeys: ["APP_SECRET"] });
    expect(undeclaredSecretKeys({ keys, envVars })).toEqual([
      "EMAIL_HOST",
      "EMAIL_PASS",
    ]);
  });

  it("warns about nothing when the .env file is itself the allowlist", async ({
    expect,
  }) => {
    const { resolve } = await setup({ ".env.production": envFile });
    const { keys, envVars } = await resolve({});
    expect(undeclaredSecretKeys({ keys, envVars })).toEqual([]);
  });
});
