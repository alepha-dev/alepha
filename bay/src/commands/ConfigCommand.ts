import { $inject, z } from "alepha";
import { $command, CommandError } from "alepha/command";

import { parseValue } from "../config/colonPath.ts";
import { ConfigStore } from "../config/ConfigStore.ts";
import { ControlClient } from "../control/ControlClient.ts";
import { BayOutput } from "../core/BayOutput.ts";
import { BayPaths } from "../core/BayPaths.ts";

const userFlag = z
  .boolean()
  .describe("The user-mode Bay's config, even as root")
  .optional();

/**
 * `bay get`, `bay set` and `bay del`: `config.json` by colon path.
 *
 * ```bash
 * bay get                          # the whole effective config, secrets masked
 * bay get apps:proxy:port
 * bay set apps true                # apps:enabled
 * bay set metrics:units '["docker.service"]'
 * echo "$TOKEN" | bay set lore:token -
 * bay del apps:proxy:port          # back to its default
 * ```
 *
 * A change is validated against the whole schema before it is written, and
 * a running daemon reloads at once.
 */
export class ConfigCommand {
  protected readonly store = $inject(ConfigStore);
  protected readonly paths = $inject(BayPaths);
  protected readonly control = $inject(ControlClient);
  protected readonly out = $inject(BayOutput);

  public readonly get = $command({
    name: "get",
    description: "Show the config, or one key (secrets masked unless --reveal)",
    args: z
      .text({ title: "key", description: "A colon path, apps:proxy:port" })
      .optional(),
    flags: z.object({
      reveal: z.boolean().describe("Show secrets in full").optional(),
      json: z.boolean().describe("Answer as JSON").optional(),
      user: userFlag,
    }),
    handler: async ({ args, flags }) => {
      const { config: path } = this.paths.resolve(flags.user);
      const config = this.store.parse(await this.store.readRaw(path));
      const key = args ? this.store.resolveKey(args) : undefined;
      let value = this.store.get(config, key);
      if (value === undefined) {
        // One line and exit 1, like any refusal: not a crash.
        throw new CommandError(`${key} is not set and has no default`);
      }
      if (!flags.reveal) {
        value = this.store.mask(value, key);
      }
      if (flags.json) {
        this.out.json(value);
        return;
      }
      if (
        typeof value === "object" &&
        value !== null &&
        !Array.isArray(value)
      ) {
        for (const line of this.flatten(value, key ?? "")) {
          this.out.line(line);
        }
        return;
      }
      this.out.line(typeof value === "string" ? value : JSON.stringify(value));
    },
  });

  public readonly set = $command({
    name: "set",
    description: "Set a key (value - reads stdin), validated, and reload Bay",
    args: z.tuple([
      z.text({
        title: "key",
        description: "A colon path, or a module name for its enabled switch",
      }),
      z.string().meta({
        title: "value",
        description: "JSON, or a plain string; - reads stdin",
      }),
    ]),
    flags: z.object({ user: userFlag }),
    handler: async ({ args, flags }) => {
      const [key, text] = args;
      const raw =
        text === "-" ? (await Bun.stdin.text()).replace(/\n$/, "") : text;
      const paths = this.paths.resolve(flags.user);
      await this.store.set(paths.config, key, parseValue(raw));
      const resolved = this.store.resolveKey(key);
      this.out.line(`${resolved} set${await this.reload(paths.socket)}`);
    },
  });

  public readonly del = $command({
    name: "del",
    description: "Remove a key, back to its default, and reload Bay",
    args: z.text({ title: "key", description: "A colon path" }),
    flags: z.object({ user: userFlag }),
    handler: async ({ args, flags }) => {
      const paths = this.paths.resolve(flags.user);
      await this.store.del(paths.config, args);
      this.out.line(
        `${this.store.resolveKey(args)} removed${await this.reload(paths.socket)}`,
      );
    },
  });

  /** Tell a running daemon to reload; the suffix says whether it did. */
  protected async reload(socket: string): Promise<string> {
    if (!(await this.control.alive(socket))) {
      return " (Bay is not running: it reads it at start)";
    }
    await this.control.request(socket, "POST", "/v1/reload");
    return ", Bay reloaded";
  }

  protected flatten(value: object, prefix: string): string[] {
    const lines: string[] = [];
    for (const [name, child] of Object.entries(value)) {
      const key = prefix ? `${prefix}:${name}` : name;
      if (
        typeof child === "object" &&
        child !== null &&
        !Array.isArray(child)
      ) {
        lines.push(...this.flatten(child, key));
      } else {
        lines.push(
          `${key} = ${typeof child === "string" ? child : JSON.stringify(child)}`,
        );
      }
    }
    return lines;
  }
}
