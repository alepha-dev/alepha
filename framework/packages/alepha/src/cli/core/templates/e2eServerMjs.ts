/**
 * Starts one server of an `alepha e2e` run, and writes how it ended when it
 * ends before the run does (#Q6869): Playwright no longer looks at a server
 * once it has answered.
 *
 * Playwright ends a server by killing its process group, this process with
 * it, so a server that lasted the whole run leaves nothing.
 *
 * `ALEPHA_E2E_SERVER` holds the command line, the file to write, the one whose
 * presence says the run is over, and the `NODE_OPTIONS` declared for the
 * server, which this process must not take (a port to inspect, for one). The
 * server does not see it.
 */
export const e2eServerMjs = () =>
  `
// Written by \`alepha e2e\` on every run.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { constants } from "node:os";
import { dirname } from "node:path";

const { command, exit, over, nodeOptions } = JSON.parse(
  process.env.ALEPHA_E2E_SERVER,
);
delete process.env.ALEPHA_E2E_SERVER;
if (nodeOptions) process.env.NODE_OPTIONS = nodeOptions;

const child = spawn(command, {
  shell: true,
  stdio: ["inherit", "pipe", "pipe"],
});

let output = "";
for (const name of ["stdout", "stderr"]) {
  child[name].setEncoding("utf8");
  child[name].on("data", (chunk) => {
    process[name].write(chunk);
    output = (output + chunk).slice(-16_000);
  });
}

// A signal sent to the whole group has reached the server too: stay to say how
// it ended. Sent to this process alone, it is passed on.
for (const signal of ["SIGTERM", "SIGINT", "SIGHUP", "SIGUSR2"]) {
  process.on(signal, () => setTimeout(() => child.kill(signal), 1000));
}

let ended = false;
const end = (code, signal) => {
  if (ended) return;
  ended = true;
  // Stopped with the run, by its teardown or by Playwright on Windows, which
  // does not kill a whole tree at once.
  if (existsSync(over)) process.exit(code || 1);
  // A shell says 128 + n of the signal that ended its command.
  signal ??= Object.entries(constants.signals).find(
    ([, number]) => code === 128 + number,
  )?.[0];
  mkdirSync(dirname(exit), { recursive: true });
  // Renamed into place: the file is never read half written.
  writeFileSync(\`\${exit}.tmp\`, JSON.stringify({ code, signal, output }));
  renameSync(\`\${exit}.tmp\`, exit);
  process.exit(code || 1);
};

child.on("error", (error) => {
  output += String(error);
  end(1);
});
child.on("close", end);
// A process the server left behind may hold its output open.
child.on("exit", (code, signal) => setTimeout(() => end(code, signal), 500));
`.trim() + "\n";
