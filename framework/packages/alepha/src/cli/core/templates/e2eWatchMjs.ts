/**
 * The global setup of an `alepha e2e` run, which Playwright runs once the
 * servers have answered: it interrupts the run, as Ctrl-C does, when one of
 * them ends (#Q6869). As with Ctrl-C, an interruption that falls between two
 * tests lets Playwright finish the second, and start no other.
 *
 * @param exits - The folder {@link e2eServerMjs} writes to.
 * @param over - The file to write once the tests are done: a server that ends
 *   from then on is no failure.
 */
export const e2eWatchMjs = (exits: string, over: string) =>
  `
// Written by \`alepha e2e\` on every run.
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";

const ended = () => {
  try {
    return readdirSync(${JSON.stringify(exits)}).some((it) => it.endsWith(".json"));
  } catch {
    return false;
  }
};

export default () => {
  const timer = setInterval(() => {
    if (!ended()) return;
    clearInterval(timer);
    // Emitted rather than sent: Windows ends a process it sends a signal to.
    if (!process.emit("SIGINT", "SIGINT")) process.exit(1);
  }, 200);
  timer.unref();
  return () => {
    clearInterval(timer);
    mkdirSync(${JSON.stringify(exits)}, { recursive: true });
    writeFileSync(${JSON.stringify(over)}, "");
  };
};
`.trim() + "\n";
