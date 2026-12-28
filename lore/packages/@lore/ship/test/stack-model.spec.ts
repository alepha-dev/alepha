import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { Alepha } from "alepha";
import { load as parseYaml } from "js-yaml";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  StackComposeParser,
  StackController,
  StackTargets,
} from "../src/api/index.ts";
import { gzip, tar } from "../src/testing/artifactTarball.ts";
import {
  bootStackSpec,
  createStack,
  lentMachine,
  stackWorld,
} from "./support/stackWorld.ts";

/**
 * The target-neutral stack model and the per-target checks (#Q2691).
 *
 * `test/fixtures/bay/compose/` is the conformance set: the files Bay's own
 * acceptance tests deploy are accepted here, and each refused case carries
 * the words Bay uses, so a file fails at upload exactly where and how it
 * would fail on the machine.
 */
const fixtures = join(import.meta.dirname, "fixtures/bay/compose");

const accepted = readdirSync(join(fixtures, "accepted"));
const refused = parseYaml(
  readFileSync(join(fixtures, "refused/cases.yml"), "utf8"),
) as Array<{
  name: string;
  stage: "parse" | "bay";
  expect: string;
  compose: string;
}>;

const filesOf = (dir: string) => readdirSync(dir);

describe("the stack model", () => {
  const parser = new StackComposeParser();
  const targets = new StackTargets();

  describe("Bay's compose fixtures", () => {
    for (const name of accepted) {
      it(`${name} is read and accepted by Bay`, ({ expect }) => {
        const dir = join(fixtures, "accepted", name);
        const model = parser.parse(
          readFileSync(join(dir, "compose.yml"), "utf8"),
          filesOf(dir),
        );
        expect(() => targets.assert(model, ["bay"])).not.toThrow();
        expect(model.services.length).toBeGreaterThan(0);
      });
    }

    for (const c of refused) {
      it(`${c.name} is refused with Bay's words`, ({ expect }) => {
        const run = () => targets.assert(parser.parse(c.compose, []), ["bay"]);
        expect(run).toThrow(c.expect);
        if (c.stage === "parse") {
          expect(() => parser.parse(c.compose, [])).toThrow(c.expect);
        } else {
          expect(() => parser.parse(c.compose, [])).not.toThrow();
        }
      });
    }
  });

  it("refuses a mount inside another one with Bay's words, and accepts them side by side", ({
    expect,
  }) => {
    const files = ["d/x/a", "d/conf", "dd/a"];
    const refuse = (lines: string[]) =>
      targets.targets.bay!.refuse(parser.parse(lines.join("\n"), files));
    expect(
      refuse([
        "services:",
        "  a: {image: busybox, volumes: ['./d:/d']}",
        "  b: {image: busybox, volumes: ['./d/x:/host', './dd:/dd'], configs: [c]}",
        "configs:",
        "  c: {file: ./d/conf}",
      ]),
    ).toEqual([
      "service b: bind mount ./d/x is inside ./d, which is mounted too: a container could replace it with a link to the host's files. Mount one or the other",
      "config c: file ./d/conf is inside ./d, which is mounted too: a container could replace it with a link to the host's files. Mount one or the other",
    ]);
    expect(
      refuse([
        "services:",
        "  a: {image: busybox, volumes: ['./d:/d', './d:/again', './dd:/dd'], logging: {driver: '${LOG}'}}",
        "networks:",
        "  default: {driver: bridge, internal: true}",
      ]),
    ).toEqual([]);
  });

  describe("what the model holds", () => {
    it("reads apps, routes, ports, mounts, dependencies, healthchecks and backup hooks", ({
      expect,
    }) => {
      const dir = join(fixtures, "accepted/app-stack");
      const model = parser.parse(
        readFileSync(join(dir, "compose.yml"), "utf8"),
        [],
      );
      const byName = Object.fromEntries(model.services.map((s) => [s.name, s]));
      expect(byName.api).toMatchObject({
        kind: "app",
        app: "api",
        routes: ["@", "api"],
        dependsOn: ["cache", "db"],
      });
      expect(byName.db).toMatchObject({
        kind: "service",
        image: "postgres:17-alpine",
        healthcheck: true,
        backup: { kind: "postgres", user: "app", db: "app" },
        mounts: [
          {
            kind: "volume",
            source: "pgdata",
            target: "/var/lib/postgresql/data",
          },
        ],
        environment: ["POSTGRES_DB", "POSTGRES_PASSWORD", "POSTGRES_USER"],
      });
      expect(model.volumes).toEqual(["pgdata"]);
    });

    it("reads x-lore.replicas on an app service, and leaves it absent when the file sets none", ({
      expect,
    }) => {
      const model = parser.parse(
        [
          "services:",
          "  web:",
          "    x-lore: {app: acme, routes: ['@'], replicas: 3}",
          "  worker:",
          "    x-lore: {app: jobs}",
        ].join("\n"),
        [],
      );
      const of = (name: string) => model.services.find((s) => s.name === name);
      expect(of("web")?.replicas).toBe(3);
      expect(of("worker")?.replicas).toBeUndefined();
      expect(() => targets.assert(model, ["bay"])).not.toThrow();
    });

    it("accepts the keys and values Bay accepts, and leaves a variable for the machine to judge", ({
      expect,
    }) => {
      const model = parser.parse(
        [
          "services:",
          "  web:",
          "    image: nginx",
          "    x-team: {owner: ops}",
          "    cap_drop: [ALL]",
          "    privileged: false",
          "    network_mode: 'service:db'",
          "    ipc: private",
          "    volumes_from: [db]",
          "    post_start: [{command: id, privileged: false}]",
          "  db:",
          "    image: postgres:17",
          "    network_mode: '${NET:-none}'",
          "    privileged: '${PRIVILEGED:-false}'",
        ].join("\n"),
        [],
      );
      expect(model.services.map((s) => s.bayRefusals)).toEqual([[], []]);
      expect(() => targets.assert(model, ["bay"])).not.toThrow();
    });

    it("judges the keys of a service Bay starts, not of one behind a profile", ({
      expect,
    }) => {
      const refusals = (web: string) =>
        Object.fromEntries(
          parser
            .parse(
              [
                "services:",
                `  web: {image: nginx${web}}`,
                "  dbg: {image: busybox, profiles: [debug], cap_add: [NET_ADMIN]}",
              ].join("\n"),
              [],
            )
            .services.map((s) => [s.name, s.bayRefusals?.length]),
        );
      expect(refusals("")).toEqual({ dbg: 0, web: 0 });
      // Compose merges its keys into the service that extends it.
      expect(refusals(", extends: {service: dbg}")).toEqual({ dbg: 1, web: 0 });
      expect(refusals(", extends: dbg")).toEqual({ dbg: 1, web: 0 });
      expect(refusals(", profiles: [], cap_add: [ALL]")).toEqual({
        dbg: 0,
        web: 1,
      });
    });

    it("sorts a volume's own name from external, in each spelling Compose takes", ({
      expect,
    }) => {
      const model = parser.parse(
        [
          "services:",
          "  web:",
          "    image: nginx",
          "volumes:",
          "  plain: {}",
          "  notexternal: {external: false}",
          "  named: {name: other_data}",
          "  shared: {external: true}",
          "  sharednamed: {external: true, name: other_data}",
          "  old: {external: {name: other_data}}",
        ].join("\n"),
        [],
      );
      expect(model.volumesWithName).toEqual(["named"]);
      expect(model.volumesExternal).toEqual(["old", "shared", "sharednamed"]);
    });

    it("lets a service name its own stack and the files its bundle carries", ({
      expect,
    }) => {
      const model = parser.parse(
        [
          "services:",
          "  db: {image: nginx}",
          "  sidecar:",
          "    image: nginx",
          '    network_mode: "service:db"',
          '    pid: "service:db"',
          "  web:",
          "    image: nginx",
          "    volumes_from: [db]",
          "    env_file:",
          "      - ./app.env",
          "      - {path: ./optional.env, required: false}",
          "networks:",
          "  backend: {driver: bridge}",
          "secrets:",
          "  key: {file: ./key.txt}",
          "  fromenv: {environment: SECRET}",
          "configs:",
          "  inline: {content: hello}",
        ].join("\n"),
        ["app.env", "key.txt"],
      );
      expect(() => targets.assert(model, ["bay"])).not.toThrow();
      expect(model.usesInclude).toBe(false);
    });

    it("reads an env_file in each spelling Compose takes", ({ expect }) => {
      const model = parser.parse(
        [
          "services:",
          "  one: {image: nginx, env_file: /etc/one.env}",
          "  many:",
          "    image: nginx",
          "    env_file:",
          "      - ../up.env",
          "      - {path: /etc/two.env, required: false}",
        ].join("\n"),
        [],
      );
      const byName = Object.fromEntries(model.services.map((s) => [s.name, s]));
      expect(byName.one.hostEnvFiles).toEqual(["/etc/one.env"]);
      expect(byName.many.hostEnvFiles).toEqual(["../up.env", "/etc/two.env"]);
    });

    it("applies merge keys from an x- anchor, as Compose does", ({
      expect,
    }) => {
      const model = parser.parse(
        [
          "x-common: &common",
          "  env_file: /etc/common.env",
          "services:",
          "  web:",
          "    <<: *common",
          "    image: nginx",
        ].join("\n"),
        [],
      );
      expect(model.services[0].hostEnvFiles).toEqual(["/etc/common.env"]);
    });

    it("lists interpolated variables, required unless they carry a default, and never a value", ({
      expect,
    }) => {
      const model = parser.parse(
        [
          "services:",
          "  db:",
          "    image: redis:${TAG:-7}",
          "    environment:",
          "      A: ${SECRET}",
          "      B: $$NOT_A_VAR",
          "      C: $PLAIN",
          "      D: ${STRICT:?set it}",
          "    # comment ${IN_COMMENT}",
        ].join("\n"),
        [],
      );
      expect(model.variables).toEqual([
        { name: "PLAIN", required: true },
        { name: "SECRET", required: true },
        { name: "STRICT", required: true },
        { name: "TAG", required: false },
      ]);
      expect(JSON.stringify(model)).not.toContain("set it");
    });

    it("keeps Umami's escaped $${POSTGRES_USER} out of the variables", ({
      expect,
    }) => {
      const model = parser.parse(
        readFileSync(join(fixtures, "accepted/umami/compose.yml"), "utf8"),
        [],
      );
      expect(model.variables).toEqual([]);
      expect(model.services.map((s) => s.name)).toEqual(["db", "umami"]);
    });
  });

  describe("other targets", () => {
    it("Cloudflare runs apps only; Kubernetes refuses the host", ({
      expect,
    }) => {
      const model = parser.parse(
        "services:\n  api: {x-lore: {app: api}}\n  db:\n    image: postgres\n    network_mode: host\n",
        [],
      );
      expect(() => targets.assert(model, ["cloudflare"])).toThrow(
        "service db: Cloudflare runs apps only",
      );
      expect(() => targets.assert(model, ["kubernetes"])).toThrow(
        "network_mode host is not allowed on Kubernetes",
      );
      const appsOnly = parser.parse(
        "services:\n  api: {x-lore: {app: api}}\n",
        [],
      );
      expect(() =>
        targets.assert(appsOnly, ["cloudflare", "kubernetes", "bay"]),
      ).not.toThrow();
    });
  });
});

describe("uploading a revision", () => {
  let alepha: Alepha;

  beforeEach(async () => {
    alepha = await bootStackSpec();
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const upload = async (
    w: Awaited<ReturnType<typeof stackWorld>>,
    stackId: string,
    file: File,
  ) =>
    (
      await alepha
        .inject(StackController)
        .uploadStackRevision.fetch(
          { params: { projectId: w.project.id, stackId }, body: { file } },
          { user: w.user },
        )
    ).data;

  it("stores a bare compose file as a one-file bundle, with its model and text", async ({
    expect,
  }) => {
    const w = await stackWorld(alepha);
    const stack = await createStack(alepha, w, { name: "umami" });
    const text = readFileSync(
      join(fixtures, "accepted/umami/compose.yml"),
      "utf8",
    );
    const revision = await upload(
      w,
      stack.id,
      new File([text], "compose.yml", { type: "application/octet-stream" }),
    );
    expect(revision.number).toBe(1);
    expect(revision.compose).toBe(text);
    expect(JSON.parse(revision.model).services).toHaveLength(2);
    expect(revision.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("reads a tar.gz bundle and checks its bind mounts against what it carries", async ({
    expect,
  }) => {
    const w = await stackWorld(alepha);
    const stack = await createStack(alepha, w, { name: "broker" });
    const dir = join(fixtures, "accepted/mosquitto");
    const files = Object.fromEntries(
      filesOf(dir).map((f) => [f, readFileSync(join(dir, f), "utf8")]),
    );
    const revision = await upload(
      w,
      stack.id,
      new File([(await gzip(tar(files))) as BlobPart], "bundle.tar.gz", {
        type: "application/gzip",
      }),
    );
    expect(JSON.parse(revision.model).services[0].tcp).toBe(21883);

    const { "mosquitto.conf": _conf, ...lacking } = files;
    await expect(
      upload(
        w,
        stack.id,
        new File([(await gzip(tar(lacking))) as BlobPart], "bundle.tar.gz", {
          type: "application/gzip",
        }),
      ),
    ).rejects.toThrow("not in the bundle");
  });

  it("refuses what the stack's machine cannot run, before anything is stored", async ({
    expect,
  }) => {
    const w = await stackWorld(alepha);
    const machine = await lentMachine(w);
    const stack = await createStack(alepha, w, {
      name: "web",
      machineId: machine.id,
    });
    await expect(
      upload(
        w,
        stack.id,
        new File(
          ["services:\n  web: {image: nginx, privileged: true}\n"],
          "compose.yml",
        ),
      ),
    ).rejects.toThrow("privileged is not allowed on Bay");
    expect(
      await w.rows.revisions.findMany({ where: { stackId: { eq: stack.id } } }),
    ).toEqual([]);
  });
});
