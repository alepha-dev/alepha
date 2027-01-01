import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { Alepha } from "alepha";
import { CliProvider } from "alepha/command";
import {
  FileSystemProvider,
  NodeFileSystemProvider,
  NodeShellProvider,
  ShellProvider,
} from "alepha/system";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { defineConfig } from "../../config/defineConfig.ts";
import type { E2eOptions } from "../atoms/e2eOptions.ts";
import { E2eCommand } from "../commands/e2e.ts";

/**
 * Runs Playwright for real, on an app that is already built, and keeps what
 * it printed. No browser: no test here opens a page.
 */
class PlaywrightShell extends NodeShellProvider {
  public output = "";

  public override async run(
    command: string | string[],
    options: Parameters<NodeShellProvider["run"]>[1] = {},
  ): Promise<string> {
    if (!/ test /.test(String(command))) {
      return "";
    }
    return await super.run(command, {
      ...options,
      capture: true,
      onOutput: (chunk) => {
        this.output += chunk;
      },
    });
  }
}

/**
 * An app on the real core, run from its source: what it logs of a signal
 * depends on the `LOG_LEVEL` the run gives it.
 */
const CORE_SERVER = `
import { createServer } from "node:http";
import { Alepha, run } from "alepha";
import { AlephaLogger } from "alepha/logger";
run(Alepha.create().with(AlephaLogger));
createServer((req, res) => {
  res.end("ok");
  if (req.url === "/term") process.kill(process.pid, "SIGTERM");
}).listen(Number(process.env.SERVER_PORT));
`;

/**
 * A server that answers, then does what `GET /end` is told to.
 */
const SERVER = `
import { createServer } from "node:http";
createServer((req, res) => {
  res.end("ok");
  if (req.url === "/crash") {
    console.error("Out of luck");
    process.exitCode = 3;
    setTimeout(() => process.exit(), 50);
  }
  if (req.url === "/kill") process.kill(process.pid, "SIGKILL");
  if (req.url === "/usr2") process.kill(0, "SIGUSR2");
}).listen(Number(process.env.SERVER_PORT));
`;

// A run of Playwright each, two seconds on a machine at rest.
describe("E2eRunner, on a server that ends", { timeout: 60_000 }, () => {
  let app: string;

  beforeEach(() => {
    app = realpathSync(mkdtempSync(join(tmpdir(), "alepha-e2e-run-")));
    write("package.json", JSON.stringify({ name: "acme", type: "module" }));
    write("dist/index.node.js", SERVER);
    write(
      "dist/manifest.json",
      JSON.stringify({
        manifestVersion: 2,
        project: "acme",
        runtimes: [{ runtime: "node", entry: "index.node.js" }],
        resources: {
          hasDatabase: false,
          hasBucket: false,
          hasAnalytics: false,
          hasKV: false,
          hasQueue: false,
          hasCron: false,
          hasWebSocket: false,
        },
        crons: [],
        secrets: [],
        variables: [],
      }),
    );
    mkdirSync(join(app, "node_modules/@playwright"), { recursive: true });
    symlinkSync(
      dirname(
        createRequire(import.meta.url).resolve("@playwright/test/package.json"),
      ),
      join(app, "node_modules/@playwright/test"),
      "junction",
    );
    // Playwright refuses to start where it reads JEST_WORKER_ID, and Bun's
    // test runner sets it.
    for (const name of ["CI", "E2E_PORT", "JEST_WORKER_ID"]) {
      vi.stubEnv(name, undefined);
    }
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(app, { recursive: true, force: true });
  });

  const write = (path: string, content: string) => {
    mkdirSync(dirname(join(app, path)), { recursive: true });
    writeFileSync(join(app, path), content);
  };

  /**
   * A first test that calls `path`, one that waits, and one that must never
   * start: an interruption that falls between two tests lets the second end.
   */
  const writeSpec = (path: string) =>
    write(
      "e2e/home.spec.ts",
      `import { writeFileSync } from "node:fs";
import { test } from "@playwright/test";
test("first", async ({ baseURL }) => {
  await fetch(baseURL + "${path}").catch(() => {});
});
test("second", async () => {
  await new Promise((resolve) => setTimeout(resolve, 10_000));
});
test("third", async () => {
  writeFileSync("third", "");
});
`,
    );

  const run = async (e2e?: E2eOptions) => {
    const alepha = Alepha.create({ env: { LOG_LEVEL: "silent" } })
      .with({ provide: FileSystemProvider, use: NodeFileSystemProvider })
      .with({ provide: ShellProvider, use: PlaywrightShell });
    defineConfig({ e2e })(alepha);
    const error = await alepha
      .inject(CliProvider)
      .run(alepha.inject(E2eCommand).e2e, { argv: "", root: app })
      .then(
        () => undefined,
        (it: Error) => it,
      );
    return { error, output: alepha.inject(PlaywrightShell).output };
  };

  it("stops the run, and says the exit code and the last output", async () => {
    writeSpec("/crash");

    const { error, output } = await run();

    expect(error?.message).toContain('The server "app" exited with code 3');
    expect(error?.message).toContain("Out of luck");
    expect(output).toContain("did not run");
    expect(existsSync(join(app, "third"))).toBe(false);
  });

  it.skipIf(process.platform === "win32")(
    "names the signal that killed it",
    async () => {
      writeSpec("/kill");

      const { error } = await run();

      expect(error?.message).toContain(
        'The server "app" was ended by SIGKILL before the end of the run.',
      );
    },
  );

  it.skipIf(process.platform === "win32")(
    "sees a server whose whole process group got the signal",
    async () => {
      writeSpec("/usr2");

      const { error } = await run();

      expect(error?.message).toContain('The server "app" was ended by SIGUSR2');
    },
  );

  it.skipIf(process.platform === "win32")(
    "prints the signal an Alepha app stopped on",
    async () => {
      write("dist/index.node.js", CORE_SERVER);
      symlinkSync(
        dirname(createRequire(import.meta.url).resolve("alepha/package.json")),
        join(app, "node_modules/alepha"),
        "junction",
      );
      writeSpec("/term");

      const { error } = await run();

      expect(error?.message).toContain("exited with code 0");
      expect(error?.message).toMatch(/Received signal.*SIGTERM/);
    },
  );

  it("watches the other servers too", async () => {
    write(
      "e2e/home.spec.ts",
      `import { test } from "@playwright/test";
test("first", async () => {
  await fetch(process.env.E2E_URL_IDP + "/crash").catch(() => {});
  await new Promise((resolve) => setTimeout(resolve, 10_000));
});
`,
    );

    const { error } = await run({
      servers: {
        idp: {
          command: "node dist/index.node.js",
          env: (e2e) => ({ SERVER_PORT: String(e2e.port("idp")) }),
        },
      },
    });

    expect(error?.message).toContain('The server "idp" exited with code 3');
    expect(error?.message).not.toContain('"app"');
  });

  it("says nothing of the servers Playwright stops at the end", async () => {
    write(
      "e2e/home.spec.ts",
      `import { test } from "@playwright/test";
test("first", async ({ baseURL }) => {
  await fetch(baseURL!);
});
`,
    );

    const { error, output } = await run();

    expect(error).toBeUndefined();
    expect(output).toContain("1 passed");
  });

  it("lets the app's own teardown stop a server", async () => {
    write(
      "e2e/home.spec.ts",
      `import { test } from "@playwright/test";
test("first", async ({ baseURL }) => {
  await fetch(baseURL!);
});
`,
    );
    write(
      "e2e/teardown.ts",
      `export default async () => {
  await fetch(process.env.E2E_URL + "/crash");
  await new Promise((resolve) => setTimeout(resolve, 1500));
};
`,
    );

    const { error, output } = await run({
      playwright: { globalTeardown: "./e2e/teardown.ts" },
    });

    expect(error).toBeUndefined();
    expect(output).toContain("1 passed");
  });
});
