/**
 * What `smoke.ts` (the packed npm package) and `smoke-binary.ts` (the
 * compiled binary) both check: Bay answers its version, prints its guides
 * offline, starts, and stops cleanly on SIGTERM.
 */
import { join } from "node:path";

import pkg from "../package.json" with { type: "json" };

export function fail(message: string): never {
  console.error(`smoke: ${message}`);
  process.exit(1);
}

export async function exec(
  cmd: string[],
  cwd: string,
  env?: Record<string, string>,
): Promise<string> {
  const proc = Bun.spawn(cmd, {
    cwd,
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0) {
    fail(`${cmd.join(" ")} exited ${code}\n${stdout}\n${stderr}`);
  }
  return stdout;
}

/**
 * Run `bay` (the command that starts it) from `cwd`, its home a new folder
 * under `work`, and answer what `bay version` said.
 */
export async function checkBay(
  bay: string[],
  cwd: string,
  work: string,
): Promise<{ version: string; bun: string }> {
  const name = bay.join(" ");
  const version = JSON.parse(await exec([...bay, "version", "--json"], cwd));
  if (version.version !== pkg.version) {
    fail(`${name} version answered ${version.version}, not ${pkg.version}`);
  }

  const section = await exec([...bay, "docs", "lore-connector#agents"], cwd);
  if (!section.startsWith("### Agents")) {
    fail(`${name} docs lore-connector#agents printed ${section.slice(0, 200)}`);
  }

  const daemon = Bun.spawn([...bay, "start", "--user", "--foreground"], {
    cwd,
    env: { ...process.env, BAY_HOME: join(work, "home") },
    stdout: "pipe",
    stderr: "pipe",
  });
  const output: string[] = [];
  const drain = async (stream: ReadableStream<Uint8Array>) => {
    for await (const chunk of stream) {
      output.push(new TextDecoder().decode(chunk));
    }
  };
  const reader = Promise.all([drain(daemon.stdout), drain(daemon.stderr)]);
  const deadline = performance.now() + 15_000;
  while (!output.join("").includes("running") && performance.now() < deadline) {
    if (daemon.exitCode !== null) {
      fail(`bay start exited early (${daemon.exitCode}): ${output.join("")}`);
    }
    await Bun.sleep(100);
  }
  if (!output.join("").includes("running")) {
    daemon.kill("SIGKILL");
    fail(`bay start never said it runs: ${output.join("")}`);
  }
  daemon.kill("SIGTERM");
  const code = await daemon.exited;
  await reader;
  if (code !== 0) {
    fail(`bay start exited ${code} on SIGTERM`);
  }
  return version;
}
