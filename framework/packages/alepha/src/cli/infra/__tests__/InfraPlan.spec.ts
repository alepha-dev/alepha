import { Alepha } from "alepha";
import { bay, cloudflare, infraOptions } from "alepha/cli/infra-lib";
import { CliProvider } from "alepha/command";
import { FileSystemProvider, MemoryFileSystemProvider } from "alepha/system";
import { describe, it } from "vitest";

import { InfraCommand } from "../commands/infra.ts";

/**
 * An app with a cache and a job queue, answered without booting one: what is
 * under test is the names `alepha infra plan` prints for them.
 */
class TestInfraCommand extends InfraCommand {
  public readonly testPlan = this.plan;

  protected override async resolveApp(): Promise<any> {
    return {
      entry: {},
      resources: {
        hasDatabase: false,
        hasBucket: false,
        hasAnalytics: false,
        hasKV: true,
        hasQueue: true,
        hasCron: false,
      },
    };
  }
}

describe("alepha infra plan", () => {
  const plan = async (options: Parameters<typeof cloudflare>[0]) => {
    const alepha = Alepha.create().with({
      provide: FileSystemProvider,
      use: MemoryFileSystemProvider,
    });
    alepha.set(infraOptions, {
      name: "my-app",
      environments: { production: cloudflare(options) },
    } as any);
    const cli = alepha.inject(CliProvider);
    const cmd = alepha.inject(TestInfraCommand);

    const writes: string[] = [];
    const original = process.stdout.write;
    process.stdout.write = ((chunk: string) => {
      writes.push(chunk);
      return true;
    }) as any;
    try {
      await cli.run(cmd.testPlan, {
        root: "/project",
        argv: "--env production --json",
      });
    } finally {
      process.stdout.write = original;
    }
    return JSON.parse(writes.join("")) as {
      resources: Array<{ label: string; value: string }>;
    };
  };

  it("names the KV namespace and the queue as the deploy creates them under a jurisdiction", async ({
    expect,
  }) => {
    const out = await plan({ jurisdiction: "eu" });

    expect(out.resources).toContainEqual({
      label: "KV",
      value: "my-app-production-eu",
    });
    expect(out.resources).toContainEqual({
      label: "Queue",
      value: "my-app-production-eu",
    });
  });

  it("leaves both names bare without a jurisdiction", async ({ expect }) => {
    const out = await plan({});

    expect(out.resources).toContainEqual({
      label: "KV",
      value: "my-app-production",
    });
    expect(out.resources).toContainEqual({
      label: "Queue",
      value: "my-app-production",
    });
  });
});

/**
 * An app whose booted graph declares `APP_SECRET` only: the `EMAIL_*` keys
 * belong to a module it registers under a condition.
 */
class UndeclaredInfraCommand extends InfraCommand {
  public readonly testPlan = this.plan;

  protected override async resolveApp(): Promise<any> {
    return {
      entry: {},
      envKeys: ["APP_SECRET"],
      resources: {
        hasDatabase: false,
        hasBucket: false,
        hasAnalytics: false,
        hasKV: false,
        hasQueue: false,
        hasCron: false,
      },
    };
  }
}

describe("alepha infra plan, undeclared secrets", () => {
  const plan = async (
    environment: ReturnType<typeof cloudflare> | ReturnType<typeof bay>,
    secrets?: { extra?: string[] },
  ) => {
    const alepha = Alepha.create().with({
      provide: FileSystemProvider,
      use: MemoryFileSystemProvider,
    });
    alepha.set(infraOptions, {
      name: "my-app",
      environments: { production: environment },
      ...(secrets ? { secrets } : {}),
    } as any);
    await alepha
      .inject(MemoryFileSystemProvider)
      .writeFile(
        "/project/.env.production",
        "APP_SECRET=s3cret\nEMAIL_HOST=smtp.example.app\nEMAIL_PASS=hunter2\nSTORAGE_PATH=/data\nCLOUDFLARE_API_TOKEN=t",
      );
    const cli = alepha.inject(CliProvider);
    const cmd = alepha.inject(UndeclaredInfraCommand);

    const out: string[] = [];
    const err: string[] = [];
    const stdout = process.stdout.write;
    const stderr = process.stderr.write;
    process.stdout.write = ((chunk: string) => {
      out.push(chunk);
      return true;
    }) as any;
    process.stderr.write = ((chunk: string) => {
      err.push(chunk);
      return true;
    }) as any;
    try {
      await cli.run(cmd.testPlan, {
        root: "/project",
        argv: "--env production --json",
      });
    } finally {
      process.stdout.write = stdout;
      process.stderr.write = stderr;
    }
    return {
      // stdout stays one JSON document: the warning went to stderr.
      json: JSON.parse(out.join("")) as {
        undeclaredSecrets?: string[];
        secretCount: number;
      },
      stderr: err.join(""),
    };
  };

  it("names the keys on stderr and in the JSON, never their values", async ({
    expect,
  }) => {
    const { json, stderr } = await plan(cloudflare({}));

    expect(json.undeclaredSecrets).toEqual([
      "EMAIL_HOST",
      "EMAIL_PASS",
      "STORAGE_PATH",
    ]);
    expect(stderr).toContain("EMAIL_HOST, EMAIL_PASS, STORAGE_PATH");
    expect(stderr).toContain("secrets: { extra:");
    expect(stderr).not.toContain("hunter2");
    // Counted as what the deploy pushes: APP_SECRET alone.
    expect(json.secretCount).toBe(1);
  });

  it("uses the target adapter's exclusions: Bay writes STORAGE_PATH itself", async ({
    expect,
  }) => {
    const { json } = await plan(bay({ host: "deploy@bay.example.app" }));

    expect(json.undeclaredSecrets).toEqual(["EMAIL_HOST", "EMAIL_PASS"]);
  });

  it("is quiet once secrets.extra lists them", async ({ expect }) => {
    const { json, stderr } = await plan(
      bay({ host: "deploy@bay.example.app" }),
      { extra: ["EMAIL_HOST", "EMAIL_PASS"] },
    );

    expect(json.undeclaredSecrets).toBeUndefined();
    expect(stderr).toBe("");
    // The two extra keys; Bay writes APP_SECRET itself.
    expect(json.secretCount).toBe(2);
  });
});
