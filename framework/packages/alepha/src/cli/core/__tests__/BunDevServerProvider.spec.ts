import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { Alepha } from "alepha";
import { FileSystemProvider, NodeFileSystemProvider } from "alepha/system";
import { afterEach, describe, expect, it } from "vitest";

import { BunDevServerProvider } from "../bun/BunDevServerProvider.ts";

const repository = fileURLToPath(
  new URL("../../../../../../..", import.meta.url),
);

/**
 * The real thing: an app on disk, its process, and requests over the port.
 */
describe.skipIf(!process.versions.bun)("BunDevServerProvider", () => {
  const cleanups: Array<() => Promise<unknown>> = [];

  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).toReversed()) {
      await cleanup();
    }
  });

  const source = (answer: string) => `
    import { Alepha, run } from "alepha";
    import { $route } from "alepha/server";
    class Api {
      hello = $route({ path: "/hello", handler: () => ${answer} });
    }
    const alepha = Alepha.create().with(Api);
    run(alepha);`;

  const start = async () => {
    const root = await mkdtemp(join(tmpdir(), "bun-dev-"));
    cleanups.push(() => rm(root, { recursive: true, force: true }));
    await mkdir(join(root, "src"));
    await mkdir(join(root, "node_modules"));
    await symlink(
      join(repository, "node_modules/alepha"),
      join(root, "node_modules/alepha"),
    );
    await writeFile(join(root, "package.json"), '{ "type": "module" }');
    const main = join(root, "src/main.ts");
    await writeFile(main, source('"one"'));

    const server = Alepha.create()
      .with({ provide: FileSystemProvider, use: NodeFileSystemProvider })
      .inject(BunDevServerProvider);
    cleanups.push(() => server.close());
    await server.init({
      root,
      port: 0,
      entry: { root, server: "src/main.ts" },
    } as never);
    const port = (server as unknown as { port: number }).port;
    return {
      edit: async (answer: string) => {
        await writeFile(main, source(answer));
        // The file system says so a moment later.
        await new Promise((done) => setTimeout(done, 300));
      },
      get: async () => {
        const response = await fetch(`http://localhost:${port}/hello`);
        return { status: response.status, body: await response.text() };
      },
    };
  };

  it("answers the request after an edit with the new code, and a broken one with its error", async () => {
    const app = await start();
    expect(await app.get()).toEqual({ status: 200, body: "one" });

    await app.edit('"two"');
    expect(await app.get()).toEqual({ status: 200, body: "two" });

    await app.edit("= broken");
    const broken = await app.get();
    expect(broken.status).toBe(500);
    expect(broken.body).toContain("main.ts");

    await app.edit('"three"');
    expect(await app.get()).toEqual({ status: 200, body: "three" });
  }, 30_000);
});
