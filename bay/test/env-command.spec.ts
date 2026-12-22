import { describe, expect, it, setDefaultTimeout } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MAX_ENV_VALUE } from "../src/helpers/appEnv.ts";
import { envSetFlag } from "../src/helpers/envFlags.ts";

const bin = join(import.meta.dir, "../src/bin/bay.ts");

// Each case starts the CLI, up to three times.
setDefaultTimeout(30_000);

/** Runs `bay ...args` against a control socket that records what it is sent. */
const run = async (args: string[], stdin = "") => {
  const dir = await mkdtemp(join(tmpdir(), "bay-env-"));
  const socket = join(dir, "control.sock");
  const sent: Array<{ path: string; body: any }> = [];
  const server = Bun.serve({
    unix: socket,
    fetch: async (request) => {
      const path = new URL(request.url).pathname;
      const body = (await request.json()) as any;
      sent.push({ path, body });
      const changed = Object.keys(body.set ?? {});
      return Response.json(
        path === "/v1/apps/env"
          ? { values: { TOKEN: "listed" }, owned: [] }
          : { changed, removed: [], keys: changed },
      );
    },
  });
  try {
    const proc = Bun.spawn([process.execPath, bin, ...args], {
      env: { ...process.env, BAY_SOCKET: socket, NO_COLOR: "1" },
      stdin: new Blob([stdin]),
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, err, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return { out: out + err, code, sent };
  } finally {
    await server.stop(true);
    await rm(dir, { recursive: true, force: true });
  }
};

/** A service account key: JSON, a PEM inside, well over 255 characters. */
const KEY = JSON.stringify({
  type: "service_account",
  private_key: `-----BEGIN PRIVATE KEY-----\n${"A=b+".repeat(400)}\n-----END PRIVATE KEY-----\n`,
});

const targets = [
  { args: ["apps", "env", "myapp/production"], path: "/v1/apps/env/set" },
  { args: ["stacks", "env", "crm/production"], path: "/v1/stacks/env" },
];

describe("variables set from the command line", () => {
  for (const { args, path } of targets) {
    const name = args.slice(0, 2).join(" ");

    it(`bay ${name} --set takes a long value whole`, async () => {
      const { code, sent, out } = await run([...args, "--set", `KEY=${KEY}`]);
      expect(out).not.toContain("Too big");
      expect(code).toBe(0);
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({ path, body: { set: { KEY } } });
    });

    it(`bay ${name} - reads KEY=VALUE lines on stdin, and --set wins`, async () => {
      const { code, sent } = await run(
        [...args, "-", "--set", "LEVEL=debug"],
        `# secrets\nKEY=${KEY}\nLEVEL=info\nNAME="a b"\n`,
      );
      expect(code).toBe(0);
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({
        path,
        body: { set: { KEY, LEVEL: "debug", NAME: "a b" } },
      });
    });

    it(`bay ${name} refuses another second argument`, async () => {
      const { code, sent, out } = await run([...args, "secrets.env"]);
      expect(code).not.toBe(0);
      expect(out).toContain("or - to read them from stdin");
      expect(sent).toEqual([]);
    });
  }

  it("reads a PEM key's newlines on stdin, and never prints a line it refuses", async () => {
    const pem = "-----BEGIN PRIVATE KEY-----\nMIIE+secret/a\n-----END-----\n";
    const app = ["apps", "env", "myapp/production"];
    const escaped = await run(
      [...app, "-"],
      `PEM="${pem.replaceAll("\n", "\\n")}"\n`,
    );
    expect(escaped.sent[0]?.body.set).toEqual({ PEM: pem });
    const literal = await run([...app, "--set", `PEM=${pem}`]);
    expect(literal.sent[0]?.body.set).toEqual({ PEM: pem });

    const raw = await run([...app, "-"], `PEM=${pem}`);
    expect(raw.code).not.toBe(0);
    expect(raw.out).toContain("line 2");
    expect(raw.out).not.toContain("MIIE");
    expect(raw.sent).toEqual([]);
  });

  it("never lists the values of an app given an empty stdin", async () => {
    const { code, sent, out } = await run(["apps", "env", "a/production", "-"]);
    expect(code).toBe(0);
    expect(sent.map((it) => it.path)).toEqual(["/v1/apps/env/set"]);
    expect(out).toContain("nothing changed");
    expect(out).not.toContain("listed");
  });

  // Past what one argument of a Linux command line holds (128 KiB).
  it("takes a value up to the limit Bay stores", () => {
    const flag = envSetFlag();
    const value = "x".repeat(MAX_ENV_VALUE);
    expect(flag.safeParse([`KEY=${value}`]).success).toBe(true);
    expect(flag.safeParse([`KEY=${value}${value}`]).success).toBe(false);
  });
});
