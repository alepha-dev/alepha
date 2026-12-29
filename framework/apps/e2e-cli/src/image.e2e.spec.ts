/**
 * `alepha image` on real Docker.
 *
 * The specs of `DockerImageBuilder` and `ImageCommand` substitute
 * `MemoryShellProvider`: they check an argv and the text of a Dockerfile,
 * which cannot disagree with Docker. This suite builds the images a consumer
 * would build, runs them, and reads back what a registry holds.
 *
 * The fixture is the project `alepha init` scaffolds, on a packed `alepha`
 * (the bytes npm would serve, see `cli.e2e.spec.ts`), so no second fixture
 * app is kept in step with the scaffold.
 *
 * ⚠️ **It fails without Docker, it never skips.** A skipped case is how a
 * green run lies.
 *
 * ⚠️ **One platform, the runner's.** No emulation: a multi-platform build is
 * proved by hand, once.
 *
 * Everything it starts carries the label `dev.alepha.e2e=<run id>`, and
 * `afterAll` removes every container, volume and image of that run, on
 * failure too.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { type AddressInfo, createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { AlephaError } from "alepha";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const WORK = join(ROOT, ".e2e-tmp", "image");
const PROJECT = join(WORK, "proj");
const CLI = join(PROJECT, "node_modules", ".bin", "alepha");

/**
 * One id per run, so two worktrees running this suite at once never remove
 * each other's containers.
 */
const RUN_ID = `${process.pid}-${Date.now().toString(36)}`;
const LABEL = `dev.alepha.e2e=image-${RUN_ID}`;
const STANDARD_TAG = `alepha-e2e-standard:${RUN_ID}`;
const COMPILED_TAG = `alepha-e2e-compiled:${RUN_ID}`;
const AOT_TAG = `alepha-e2e-aot:${RUN_ID}`;

/**
 * The bases the generated Dockerfiles start from, and the registry. Pulled
 * up front, so a rate limit on a shared runner reads as a failed pull rather
 * than as a failed assertion about the image.
 */
const BASES = [
  "node:26-alpine",
  "gcr.io/distroless/cc-debian12",
  // Compiles ahead of time, in the image's own build stage: this machine
  // needs no Bun 1.5 for it.
  "oven/bun:1.5.0",
  "registry:2",
  // Reads a named volume back, since the compiled image has no shell.
  "busybox:1.37",
] as const;

const APP_SECRET = "e2e-only-not-a-real-secret-0123456789abcdef";

/**
 * A loopback port nothing listens on right now.
 */
const freePort = (): Promise<number> =>
  new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolvePort(port));
    });
  });

class Shell {
  /**
   * Run a command with an argv, never through a shell, and resolve with its
   * exit code and its combined output.
   */
  public static async run(
    command: string,
    args: string[],
    cwd: string = WORK,
    timeoutMs = 300_000,
  ): Promise<{ code: number | null; output: string }> {
    return new Promise((resolveRun, reject) => {
      const child = spawn(command, args, {
        cwd,
        env: {
          ...process.env,
          NODE_ENV: "development",
          FORCE_COLOR: "0",
          NO_COLOR: "1",
          // An agent session implies `--verbose`, which buries the output.
          CLAUDECODE: "",
          YARN_ENABLE_IMMUTABLE_INSTALLS: "false",
        },
      });
      let output = "";
      const timeout = setTimeout(() => {
        child.kill();
        reject(
          new AlephaError(
            `${command} ${args.join(" ")} timed out: ${output.slice(-4000)}`,
          ),
        );
      }, timeoutMs);
      child.stdout?.on("data", (chunk) => {
        output += chunk;
      });
      child.stderr?.on("data", (chunk) => {
        output += chunk;
      });
      child.on("error", (error) => {
        clearTimeout(timeout);
        reject(error);
      });
      child.on("close", (code) => {
        clearTimeout(timeout);
        resolveRun({ code, output });
      });
    });
  }

  /**
   * Run a command that must succeed, and return its output.
   */
  public static async ok(
    command: string,
    args: string[],
    cwd: string = WORK,
    timeoutMs?: number,
  ): Promise<string> {
    const { code, output } = await Shell.run(command, args, cwd, timeoutMs);
    if (code !== 0) {
      throw new AlephaError(
        `${command} ${args.join(" ")} exited ${code}:\n${output.slice(-8000)}`,
      );
    }
    return output;
  }
}

class Docker {
  /**
   * A file out of an image, with no shell and no process: `docker create`,
   * then `docker cp` into a directory of this run.
   */
  public static async readFile(image: string, path: string): Promise<string> {
    const id = (
      await Shell.ok("docker", ["create", "--label", LABEL, image])
    ).trim();
    const dir = join(WORK, `read-${id.slice(0, 12)}`);
    await mkdir(dir, { recursive: true });
    await Shell.ok("docker", ["cp", `${id}:${path}`, `${dir}/`]);
    return readFile(join(dir, path.split("/").at(-1) as string), "utf8");
  }

  /**
   * Wait for a container's `State.Health.Status` to reach a value, and fail
   * with what it last was and its health log when it never does.
   */
  public static async waitHealthStatus(
    id: string,
    want: string,
    timeoutMs: number,
  ): Promise<string> {
    const deadline = Date.now() + timeoutMs;
    let last = "";
    while (Date.now() < deadline) {
      last = await Docker.inspect(id, "{{.State.Health.Status}}");
      if (last === want) {
        return last;
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    const log = await Docker.inspect(id, "{{json .State.Health.Log}}");
    throw new AlephaError(
      `${id} was still '${last}' after ${timeoutMs}ms, not '${want}'. Health log: ${log}`,
    );
  }

  /**
   * `docker inspect --format`, trimmed.
   */
  public static async inspect(target: string, format: string): Promise<string> {
    return (
      await Shell.ok("docker", ["inspect", "--format", format, target])
    ).trim();
  }

  /**
   * Start a container from an image, detached, with its port 3000 published
   * on a free loopback port. Returns the container id and the base URL.
   */
  public static async start(
    image: string,
    extra: string[] = [],
  ): Promise<{ id: string; base: string }> {
    const id = (
      await Shell.ok("docker", [
        "run",
        "-d",
        "--label",
        LABEL,
        "-p",
        "127.0.0.1::3000",
        "-e",
        `APP_SECRET=${APP_SECRET}`,
        ...extra,
        image,
      ])
    ).trim();
    const port = (await Shell.ok("docker", ["port", id, "3000/tcp"]))
      .trim()
      .split("\n")[0]
      .split(":")
      .at(-1);
    return { id, base: `http://127.0.0.1:${port}` };
  }

  /**
   * Wait for `/health` to answer 200 with `ready: true`, and fail with the
   * container's own logs when it never does.
   */
  public static async waitHealthy(
    container: { id: string; base: string },
    timeoutMs = 60_000,
  ): Promise<Record<string, unknown>> {
    const deadline = Date.now() + timeoutMs;
    let last = "no answer";
    while (Date.now() < deadline) {
      try {
        const response = await fetch(`${container.base}/health`);
        const body = await response.text();
        last = `${response.status} ${body}`;
        if (response.status === 200) {
          const json = JSON.parse(body) as Record<string, unknown>;
          if (json.ready === true) {
            return json;
          }
        }
      } catch (error) {
        last = String(error);
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    const logs = await Shell.run("docker", ["logs", container.id]);
    throw new AlephaError(
      `/health never answered ready within ${timeoutMs}ms (last: ${last}).\nContainer logs:\n${logs.output.slice(-4000)}`,
    );
  }
}

/**
 * The local registry, and how to read a manifest out of it.
 */
class Registry {
  public static host = "";

  /**
   * Start the registry on a port chosen here, and set `host`.
   *
   * ⚠️ Never a port Docker picks (`127.0.0.1::5000`). The daemon pushes, not
   * this process, and on Docker Desktop it runs in a VM that reaches a fixed
   * published port on its own loopback and an ephemeral one not at all: the
   * push dies with `connection refused`.
   *
   * Another process can take the port between `freePort()` and Docker's bind.
   * That failure alone is tried again on a new port, once the container it
   * created is removed.
   */
  public static async start(attempts = 5): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      const port = await freePort();
      const name = `alepha-e2e-registry-${RUN_ID}-${attempt}`;
      const args = [
        "run",
        "-d",
        "--name",
        name,
        "--label",
        LABEL,
        "-p",
        `127.0.0.1:${port}:5000`,
        "registry:2",
      ];
      const { code, output } = await Shell.run("docker", args);
      if (code === 0) {
        Registry.host = `127.0.0.1:${port}`;
        return;
      }
      const taken = output.includes("address already in use");
      if (taken) {
        // Not `ok`: a failed removal must not hide why the start failed, and
        // `cleanup` removes by label whatever is left.
        await Shell.run("docker", ["rm", "-fv", name]);
      }
      if (!taken || attempt >= attempts) {
        throw new AlephaError(
          `docker ${args.join(" ")} exited ${code} (attempt ${attempt} of ${attempts}):\n${output.slice(-8000)}`,
        );
      }
    }
  }

  /**
   * The media types a client must accept to see an index rather than have
   * the registry pick one platform's manifest for it.
   */
  public static readonly accept = [
    "application/vnd.oci.image.index.v1+json",
    "application/vnd.oci.image.manifest.v1+json",
    "application/vnd.docker.distribution.manifest.list.v2+json",
    "application/vnd.docker.distribution.manifest.v2+json",
  ].join(", ");

  /**
   * The in-toto predicate types of every attestation an index carries: the
   * manifests buildx marks `vnd.docker.reference.type: attestation-manifest`,
   * each holding one layer per predicate.
   */
  public static async attestationPredicates(
    repository: string,
    index: {
      manifests?: Array<{
        digest: string;
        annotations?: Record<string, string>;
      }>;
    },
  ): Promise<string[]> {
    const attestations = (index.manifests ?? []).filter(
      (it) =>
        it.annotations?.["vnd.docker.reference.type"] ===
        "attestation-manifest",
    );
    const predicates: string[] = [];
    for (const attestation of attestations) {
      const manifest = await Registry.manifest(repository, attestation.digest);
      for (const layer of manifest.body.layers ?? []) {
        const type = layer.annotations?.["in-toto.io/predicate-type"];
        if (type) predicates.push(type);
      }
    }
    return predicates;
  }

  /**
   * Fetch a manifest by tag or digest, with the digest the registry gives it.
   */
  public static async manifest(
    repository: string,
    reference: string,
  ): Promise<{ digest: string; mediaType: string; body: any }> {
    const response = await fetch(
      `http://${Registry.host}/v2/${repository}/manifests/${reference}`,
      { headers: { accept: Registry.accept } },
    );
    if (response.status !== 200) {
      throw new AlephaError(
        `${repository}:${reference} is not in the registry: ${response.status} ${await response.text()}`,
      );
    }
    return {
      digest: response.headers.get("docker-content-digest") ?? "",
      mediaType: response.headers.get("content-type") ?? "",
      body: await response.json(),
    };
  }
}

/**
 * Remove whatever this run left: containers (with their anonymous volumes),
 * named volumes, and the images it built or tagged.
 */
const cleanup = async (): Promise<void> => {
  const containers = (
    await Shell.run("docker", ["ps", "-aq", "--filter", `label=${LABEL}`])
  ).output
    .split("\n")
    .filter(Boolean);
  if (containers.length) {
    await Shell.run("docker", ["rm", "-fv", ...containers]);
  }
  const volumes = (
    await Shell.run("docker", [
      "volume",
      "ls",
      "-q",
      "--filter",
      `label=${LABEL}`,
    ])
  ).output
    .split("\n")
    .filter(Boolean);
  if (volumes.length) {
    await Shell.run("docker", ["volume", "rm", "-f", ...volumes]);
  }
  const images = (
    await Shell.run("docker", [
      "images",
      "--format",
      "{{.Repository}}:{{.Tag}}",
    ])
  ).output
    .split("\n")
    .filter((it) => it.endsWith(`:${RUN_ID}`));
  if (images.length) {
    await Shell.run("docker", ["rmi", "-f", ...images]);
  }
};

describe("alepha image on real Docker", () => {
  beforeAll(async () => {
    const version = await Shell.run(
      "docker",
      ["version", "--format", "{{.Server.Version}}"],
      ROOT,
    );
    if (version.code !== 0) {
      throw new AlephaError(
        "This suite needs a running Docker daemon, and it fails rather than " +
          `skips without one.\n${version.output}`,
      );
    }
    if (!existsSync(join(ROOT, "packages/alepha/dist/bin/index.js"))) {
      throw new AlephaError(
        "packages/alepha/dist is missing: run `yarn build` before `yarn e2e-cli`. " +
          "This suite installs a packed tarball, and the tarball carries dist/.",
      );
    }

    for (const base of BASES) {
      const pulled = await Shell.run("docker", ["pull", base], ROOT);
      if (pulled.code !== 0) {
        throw new AlephaError(
          `Pulling ${base} failed, before any image was built (a registry ` +
            `rate limit reads like this):\n${pulled.output.slice(-2000)}`,
        );
      }
    }

    await rm(WORK, { recursive: true, force: true });
    await mkdir(PROJECT, { recursive: true });

    const tarball = join(WORK, "alepha.tgz");
    await Shell.ok(
      "yarn",
      ["workspace", "alepha", "pack", "-o", tarball],
      ROOT,
    );
    await writeFile(
      join(PROJECT, "package.json"),
      `${JSON.stringify({ name: "image-e2e", version: "1.0.0", private: true }, null, 2)}\n`,
    );
    await Shell.ok(
      "npm",
      ["install", "--no-audit", "--no-fund", tarball],
      PROJECT,
    );
    await Shell.ok(CLI, ["init"], PROJECT);

    await Registry.start();
  }, 600_000);

  afterAll(async () => {
    await cleanup();
    await rm(WORK, { recursive: true, force: true });
  }, 120_000);

  describe("the standard image", () => {
    beforeAll(async () => {
      await rm(join(PROJECT, "Dockerfile"), { force: true });
      // `image --sbom` refuses to attest without the build's own list.
      await writeFile(
        join(PROJECT, "alepha.config.ts"),
        `import { defineConfig } from "alepha/cli/config";

export default defineConfig({
  build: { sbom: true },
});
`,
      );
      await Shell.ok(CLI, ["build"], PROJECT);
      await Shell.ok(CLI, ["image", `--tag=${STANDARD_TAG}`], PROJECT);
    }, 600_000);

    it("is configured to run as uid 1000", async () => {
      expect(await Docker.inspect(STANDARD_TAG, "{{.Config.User}}")).toBe(
        "1000",
      );
    });

    it("boots and answers /health with ready: true, as uid 1000", async () => {
      const container = await Docker.start(STANDARD_TAG);
      const health = await Docker.waitHealthy(container);
      expect(health.ready).toBe(true);
      const uid = await Shell.ok("docker", ["exec", container.id, "id", "-u"]);
      expect(uid.trim()).toBe("1000");
    });

    it("reports healthy within seconds of boot, from its own HEALTHCHECK", async () => {
      const container = await Docker.start(STANDARD_TAG);
      const started = Date.now();
      // A one-second start interval: Docker's default first probe would only
      // run 30 seconds after start.
      const status = await Docker.waitHealthStatus(
        container.id,
        "healthy",
        20_000,
      );
      expect(status).toBe("healthy");
      expect(Date.now() - started).toBeLessThan(20_000);
    });

    it("is pushed with --sbom --provenance --push, and the index carries both attestations", async () => {
      const repository = "alepha-e2e/standard";
      await Shell.ok(
        CLI,
        [
          "image",
          "--sbom",
          "--provenance",
          "--push",
          `--tag=${Registry.host}/${repository}:${RUN_ID}`,
        ],
        PROJECT,
        600_000,
      );
      const index = await Registry.manifest(repository, RUN_ID);
      expect(index.digest).toMatch(/^sha256:[0-9a-f]{64}$/);
      expect(index.mediaType).toMatch(/index|manifest\.list/);
      // Read back by digest: the same document.
      const byDigest = await Registry.manifest(repository, index.digest);
      expect(byDigest.digest).toBe(index.digest);

      const predicates = await Registry.attestationPredicates(
        repository,
        index.body,
      );
      expect(predicates).toContain("https://spdx.dev/Document");
      expect(
        predicates.some((it) => it.startsWith("https://slsa.dev/provenance/")),
      ).toBe(true);
    });

    it("holds the build's SBOM at /app/sbom.cdx.json", async () => {
      const sbom = JSON.parse(
        await Docker.readFile(STANDARD_TAG, "/app/sbom.cdx.json"),
      );
      expect(sbom.bomFormat).toBe("CycloneDX");
      expect(
        sbom.components.some((it: { name: string }) => it.name === "alepha"),
      ).toBe(true);
    });
  });

  describe("the compiled image", () => {
    beforeAll(async () => {
      // The standard case's Dockerfile would be reused untouched: the
      // compiled variant is a different file.
      await rm(join(PROJECT, "Dockerfile"), { force: true });
      // A declared volume, and an app that writes into it at boot: what the
      // non-root default has to keep working (#Q3336).
      await writeFile(
        join(PROJECT, "alepha.config.ts"),
        `import { defineConfig } from "alepha/cli/config";

export default defineConfig({
  build: { sbom: true },
  image: { volumes: ["/data"] },
});
`,
      );
      const main = join(PROJECT, "src/main.server.ts");
      await writeFile(
        main,
        `import { writeFileSync } from "node:fs";
if (process.env.E2E_WRITE_TO) {
  writeFileSync(\`\${process.env.E2E_WRITE_TO}/boot.txt\`, "booted");
}
${await readFile(main, "utf8")}`,
      );
      await Shell.ok(CLI, ["build", "--runtime=bun"], PROJECT);
      await Shell.ok(
        CLI,
        ["image", "--compile", `--tag=${COMPILED_TAG}`],
        PROJECT,
        600_000,
      );
    }, 900_000);

    it("is configured to run as 65532:65532, not root", async () => {
      // `docker inspect`: distroless has no `id` to ask from inside.
      expect(await Docker.inspect(COMPILED_TAG, "{{.Config.User}}")).toBe(
        "65532:65532",
      );
    });

    it("writes to a named volume declared in image.volumes", async () => {
      const volume = `alepha-e2e-data-${RUN_ID}`;
      await Shell.ok("docker", ["volume", "create", "--label", LABEL, volume]);
      const container = await Docker.start(COMPILED_TAG, [
        "-v",
        `${volume}:/data`,
        "-e",
        "E2E_WRITE_TO=/data",
      ]);
      await Docker.waitHealthy(container);
      const read = await Shell.ok("docker", [
        "run",
        "--rm",
        "--label",
        LABEL,
        "-v",
        `${volume}:/data`,
        "busybox:1.37",
        "sh",
        "-c",
        "cat /data/boot.txt && stat -c ' %u:%g' /data/boot.txt",
      ]);
      expect(read.trim()).toBe("booted 65532:65532");
    });

    it("reports healthy from its own HEALTHCHECK, on a base with no shell", async () => {
      // The port is read when the probe runs, not when the image is built.
      for (const port of ["3000", "8080"]) {
        const container = await Docker.start(COMPILED_TAG, [
          "-e",
          `SERVER_PORT=${port}`,
        ]);
        const status = await Docker.waitHealthStatus(
          container.id,
          "healthy",
          20_000,
        );
        expect(status).toBe("healthy");
      }
    });

    it("boots and answers /health with ready: true", async () => {
      const container = await Docker.start(COMPILED_TAG);
      const health = await Docker.waitHealthy(container);
      expect(health.ready).toBe(true);
    });

    it("is pushed with --sbom --provenance --push, and the index carries both attestations", async () => {
      const repository = "alepha-e2e/compiled";
      // Compiling consumed `dist/` when the image above was built.
      await Shell.ok(CLI, ["build", "--runtime=bun"], PROJECT);
      await Shell.ok(
        CLI,
        [
          "image",
          "--compile",
          "--sbom",
          "--provenance",
          "--push",
          `--tag=${Registry.host}/${repository}:${RUN_ID}`,
        ],
        PROJECT,
        600_000,
      );
      const index = await Registry.manifest(repository, RUN_ID);
      expect(index.digest).toMatch(/^sha256:[0-9a-f]{64}$/);
      expect(index.mediaType).toMatch(/index|manifest\.list/);
      // Read back by digest: the same document.
      const byDigest = await Registry.manifest(repository, index.digest);
      expect(byDigest.digest).toBe(index.digest);

      const predicates = await Registry.attestationPredicates(
        repository,
        index.body,
      );
      expect(predicates).toContain("https://spdx.dev/Document");
      expect(
        predicates.some((it) => it.startsWith("https://slsa.dev/provenance/")),
      ).toBe(true);
    });

    it("holds the build's SBOM at /app/sbom.cdx.json", async () => {
      const sbom = JSON.parse(
        await Docker.readFile(COMPILED_TAG, "/app/sbom.cdx.json"),
      );
      expect(sbom.bomFormat).toBe("CycloneDX");
      expect(
        sbom.components.some((it: { name: string }) => it.name === "alepha"),
      ).toBe(true);
    });
  });

  /**
   * ⚠️ The first case to look at after a Bun upgrade: ahead-of-time
   * compilation is experimental there.
   */
  describe("the image compiled ahead of time", () => {
    let container: { id: string; base: string };

    beforeAll(async () => {
      await rm(join(PROJECT, "Dockerfile"), { force: true });
      // What an app most often does and a compiler could break: a migrated
      // table, a validated body, a service that logs under its class name.
      await writeFile(
        join(PROJECT, "src/api/NoteController.ts"),
        `import { z } from "alepha";
import { $logger } from "alepha/logger";
import { $entity, $repository, db } from "alepha/orm";
import { $action } from "alepha/server";

const notes = $entity({
  name: "notes",
  schema: z.object({ id: db.primaryKey(), title: z.text() }),
});

export class NoteController {
  protected readonly log = $logger();
  protected readonly notes = $repository(notes);

  public readonly createNote = $action({
    method: "POST",
    path: "/notes",
    schema: {
      body: z.object({ title: z.text({ minLength: 3 }) }),
      response: z.object({ id: z.text(), title: z.text() }),
    },
    handler: async ({ body }) => {
      this.log.info("Creating a note");
      return this.notes.create(body);
    },
  });
}
`,
      );
      const main = join(PROJECT, "src/main.server.ts");
      await writeFile(
        main,
        `${await readFile(main, "utf8")}
import { NoteController } from "./api/NoteController.ts";
alepha.with(NoteController);
`,
      );
      await Shell.ok(CLI, ["db", "migrations", "create"], PROJECT);
      await Shell.ok(CLI, ["build", "--runtime=bun"], PROJECT);
      await Shell.ok(
        CLI,
        ["image", "--compile", "--aot", `--tag=${AOT_TAG}`],
        PROJECT,
        600_000,
      );
      container = await Docker.start(AOT_TAG, [
        "-e",
        "DATABASE_URL=sqlite:///data/app.db",
      ]);
      await Docker.waitHealthy(container);
    }, 900_000);

    it("reports healthy from its own HEALTHCHECK", async () => {
      await Docker.waitHealthStatus(container.id, "healthy", 20_000);
    });

    it("serves its page and the client files embedded in the binary", async () => {
      const page = await (await fetch(`${container.base}/`)).text();
      const script = page.match(/(?:src|href)="(\/[^"]+\.js)"/)?.[1];
      expect(script).toBeDefined();
      const asset = await fetch(`${container.base}${script}`);
      expect(asset.status).toBe(200);
      expect(asset.headers.get("content-type")).toContain("javascript");
      expect((await asset.text()).length).toBeGreaterThan(1000);
    });

    it("writes to the table it migrated, and refuses an invalid body", async () => {
      const post = (body: unknown) =>
        fetch(`${container.base}/api/notes`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });
      const created = await post({ title: "hello" });
      expect(await created.json()).toEqual({
        id: expect.any(String),
        title: "hello",
      });
      expect((await post({ title: "no" })).status).toBe(400);
    });

    it("logs under the names of the classes", async () => {
      const { output } = await Shell.run("docker", ["logs", container.id]);
      const line = output
        .split("\n")
        .find((it) => it.includes("Creating a note"));
      expect(line).toContain("NoteController");
    });

    it("holds the binary only: no Bun, no bundle, no source map", async () => {
      const files = await Shell.ok("docker", [
        "export",
        container.id,
        "-o",
        join(WORK, "aot.tar"),
      ]).then(() => Shell.ok("tar", ["-tf", join(WORK, "aot.tar")]));
      const app = files.split("\n").filter((it) => it.startsWith("app/"));
      expect(app).toContain("app/app");
      expect(files).not.toMatch(/usr\/local\/bin\/bun/);
      expect(app.filter((it) => /\.js$|\.map$|server\//.test(it))).toEqual([]);
      // Kept beside the build, for `alepha stacktrace`.
      expect(existsSync(join(PROJECT, "dist/sourcemaps/server/bun"))).toBe(
        true,
      );
    });

    it("stops cleanly on SIGTERM", async () => {
      await Shell.ok("docker", ["stop", "-t", "10", container.id]);
      expect(await Docker.inspect(container.id, "{{.State.ExitCode}}")).toBe(
        "0",
      );
    });
  });
});
