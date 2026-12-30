import { existsSync, readFileSync } from "node:fs";

import { $inject, z } from "alepha";
import { $command, CommandError, UsageError } from "alepha/command";

import {
  decryptHostTar,
  fetchVerifiedHostBackup,
  restoreHostTar,
  targetFromConfig,
} from "../backups/HostBackups.ts";
import { ConfigStore } from "../config/ConfigStore.ts";
import { ControlClient } from "../control/ControlClient.ts";
import { BayOutput } from "../core/BayOutput.ts";
import { BayPaths } from "../core/BayPaths.ts";
import { userFlag } from "../helpers/flags.ts";

/**
 * `bay host`: encrypted host configuration and secrets backups (`backup`,
 * `backups`, `restore`) (#Q5434).
 *
 * `backup` and `backups` talk to the running daemon over the control socket;
 * `restore` runs directly against the local filesystem and refuses while Bay
 * is running so the daemon's in-memory `StateStore` cannot overwrite restored
 * `state.json`.
 */
export class HostCommand {
  protected readonly paths = $inject(BayPaths);
  protected readonly config = $inject(ConfigStore);
  protected readonly control = $inject(ControlClient);
  protected readonly out = $inject(BayOutput);

  protected async call<T>(
    user: boolean | undefined,
    path: string,
    body?: unknown,
  ): Promise<T> {
    const socket = this.paths.controlSocket(user);
    if (!(await this.control.alive(socket))) {
      throw new CommandError("Bay is not running (bay start)");
    }
    return this.control.requestWaiting<T>(socket, "POST", path, body);
  }

  public readonly backup = $command({
    name: "backup",
    description:
      "Host configuration and secrets backup status, or take one now (--now)",
    flags: z.object({
      now: z.boolean().describe("Take an encrypted host backup now").optional(),
      json: z.boolean().optional(),
      user: userFlag("The user-mode Bay, even as root"),
    }),
    handler: async ({ flags }) => {
      if (flags.now) {
        const { backup } = await this.call<{
          backup: {
            key: string;
            at: string;
            bytes: number;
            storedBytes: number;
            files: number;
            pruned: number;
          };
        }>(flags.user, "/v1/host/backup", { now: true });
        if (flags.json) {
          this.out.json(backup);
          return;
        }
        this.out.line(
          `host backup stored: ${backup.key} (${backup.files} files, ${backup.storedBytes} bytes, ${backup.pruned} pruned)`,
        );
        return;
      }
      const { status } = await this.call<{
        status: {
          recipient: string | null;
          target: string | null;
          enabled: boolean;
          schedule: string;
          retention: string;
          last: { at: string; key: string; files: number } | null;
          failure: { at: string; error: string; consecutive: number } | null;
        };
      }>(flags.user, "/v1/host/backup", { now: false });
      if (flags.json) {
        this.out.json(status);
        return;
      }
      this.out.line(`recipient ${status.recipient ?? "(unset)"}`);
      this.out.line(`target    ${status.target ?? "(unset)"}`);
      this.out.line(
        `schedule  ${status.enabled ? status.schedule : "off"} (${status.retention})`,
      );
      this.out.line(
        `last      ${status.last ? `${status.last.at} ${status.last.key} (${status.last.files} files)` : "never"}`,
      );
      if (status.failure) {
        this.out.line(
          `failing   ${status.failure.consecutive}x since ${status.failure.at}: ${status.failure.error}`,
        );
      }
    },
  });

  public readonly backups = $command({
    name: "backups",
    description: "List encrypted host backups, newest first",
    flags: z.object({
      json: z.boolean().optional(),
      user: userFlag("The user-mode Bay, even as root"),
    }),
    handler: async ({ flags }) => {
      const { backups } = await this.call<{
        backups: Array<{ key: string; at: string; storedBytes: number }>;
      }>(flags.user, "/v1/host/backups", {});
      if (flags.json) {
        this.out.json(backups);
        return;
      }
      if (!backups.length) {
        this.out.line("no host backups");
        return;
      }
      for (const b of backups) {
        this.out.line(
          `${b.at}  ${String(b.storedBytes).padStart(10)}  ${b.key}`,
        );
      }
    },
  });

  public readonly restore = $command({
    name: "restore",
    description:
      "Restore Bay config, state, apps' .env, stacks, and ingress locally (Bay must be stopped)",
    flags: z.object({
      identity: z
        .text({
          description:
            "Path to the age identity file (decrypts a .tar.age from --file or the backup target)",
        })
        .optional(),
      file: z
        .text({
          description:
            "Local archive path, or `-` for stdin (.tar.age with --identity, or pre-decrypted .tar without --identity)",
        })
        .optional(),
      key: z
        .text({
          description:
            "Specific host backup key to fetch from the configured target (default: newest)",
        })
        .optional(),
      force: z
        .boolean()
        .describe("Overwrite existing config.json or state.json")
        .optional(),
      json: z.boolean().optional(),
      user: userFlag("The user-mode Bay, even as root"),
    }),
    handler: async ({ flags }) => {
      if (!flags.identity && !flags.file) {
        throw new UsageError(
          "pass --file <path|-> (pre-decrypted .tar) or --identity <file> (with --file <.tar.age> or the configured target)",
        );
      }
      if (flags.file && flags.key) {
        throw new UsageError("--file and --key cannot be combined");
      }
      const paths = this.paths.resolve(flags.user);
      if (await this.control.alive(paths.socket)) {
        throw new CommandError(
          "Bay is running: stop it first (`bay stop`) before running `bay host restore`",
        );
      }
      if (
        !flags.force &&
        (existsSync(paths.config) || existsSync(paths.state))
      ) {
        throw new CommandError(
          `refusing to overwrite existing ${paths.config} or ${paths.state}: pass --force to replace`,
        );
      }

      let tarBytes: Uint8Array;
      let sourceKey: string | undefined;

      if (flags.identity) {
        const identityText = readFileSync(flags.identity, "utf8");
        let encrypted: Uint8Array;
        if (flags.file) {
          encrypted =
            flags.file === "-"
              ? new Uint8Array(await Bun.stdin.arrayBuffer())
              : new Uint8Array(readFileSync(flags.file));
        } else {
          const cfg = this.config.parse(
            await this.config.readRaw(paths.config),
          );
          const target = targetFromConfig(cfg);
          if (!target) {
            throw new CommandError(
              "no backup target configured in config.json: pass --file <.tar.age> or configure apps:backup first",
            );
          }
          const fetched = await fetchVerifiedHostBackup(target, flags.key);
          encrypted = fetched.ciphertext;
          sourceKey = fetched.key;
        }
        tarBytes = await decryptHostTar(encrypted, identityText);
      } else {
        // Pre-decrypted .tar from local file or stdin (keeps the age identity off the host).
        tarBytes =
          flags.file === "-"
            ? new Uint8Array(await Bun.stdin.arrayBuffer())
            : new Uint8Array(readFileSync(flags.file!));
      }

      const result = restoreHostTar(tarBytes, paths, { force: flags.force });
      if (flags.json) {
        this.out.json({
          ...(sourceKey ? { key: sourceKey } : {}),
          ...result,
        });
        return;
      }
      this.out.line(
        `restored ${result.files.length} files${sourceKey ? ` from ${sourceKey}` : ""}`,
      );
      if (result.resetApps.length) {
        this.out.line(
          `reset missing-release apps in state.json (deploy to bring back): ${result.resetApps.join(", ")}`,
        );
      }
    },
  });

  public readonly host = $command({
    name: "host",
    description: "Encrypted host configuration and secrets backups",
    children: [this.backup, this.backups, this.restore],
    handler: () => {},
  });
}
