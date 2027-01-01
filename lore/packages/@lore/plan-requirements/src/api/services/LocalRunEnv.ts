import { formatReference, projects } from "@lore/core/schemas";
import { $inject } from "alepha";
import { CryptoProvider } from "alepha/crypto";
import { $repository } from "alepha/orm";
import { BadRequestError } from "alepha/server";

import type { Persona } from "../entities/personas.ts";
import { PersonaSnapshotService } from "./PersonaSnapshotService.ts";

/**
 * The environment a test or explore run starts its local build with
 * (#Q4751): the built server, on `127.0.0.1`, with the personas the run plays
 * as the framework's `TEST_ACCOUNTS` (#Q6876, refused on any but a loopback
 * address), so the agent signs in by the login page's picker or by a
 * same-origin POST, with no ticket and no deployed copy.
 *
 * ⚠️ `APP_SECRET` is throwaway on purpose, drawn at each render: never a
 * deployed copy's.
 *
 * Shell `export` lines, each value single-quoted with a `'` written
 * `'\''` (the epic's review: a `.env` file or `node --env-file` does not
 * unescape inside single quotes, so a persona named O'Brien would break the
 * JSON there).
 */
export class LocalRunEnv {
  protected readonly crypto = $inject(CryptoProvider);
  protected readonly snapshots = $inject(PersonaSnapshotService);
  protected readonly projects = $repository(projects);

  /**
   * What the app reads `TEST_ACCOUNTS` into: a `rich` text, 65,535
   * characters (`TestAccountService`).
   */
  public static readonly MAX_SNAPSHOT_LENGTH = 65_535;

  /**
   * The ports a render picks one from: far from the 3000s dev servers and
   * the 4300-4999 band of the e2e suites, so parallel jobs on one host
   * rarely meet.
   */
  public static readonly PORTS = { from: 20_000, count: 10_000 };

  /**
   * A value as one single-quoted shell word.
   */
  public static quote(value: string): string {
    return `'${value.replaceAll("'", "'\\''")}'`;
  }

  /**
   * The `TEST_ACCOUNTS` of a project's personas, in the order given. Refused
   * over the app's limit, never truncated: a shorter list plays other
   * personas.
   */
  public async snapshot(
    projectId: number,
    personas: Persona[],
  ): Promise<string> {
    const project = await this.projects.findById(projectId);
    const slug = project?.slug || `project-${projectId}`;
    const value = JSON.stringify(
      personas.map((row) => this.snapshots.toTestAccount(row, slug)),
    );
    if (value.length > LocalRunEnv.MAX_SNAPSHOT_LENGTH) {
      throw new BadRequestError(
        `The ${personas.length} personas this run plays take ${value.length} characters as TEST_ACCOUNTS; an app reads at most ${LocalRunEnv.MAX_SNAPSHOT_LENGTH}. Shorten their attributes.`,
      );
    }
    return value;
  }

  /**
   * The block of `export` lines, fresh secrets and port at each call.
   */
  public async block(projectId: number, personas: Persona[]): Promise<string> {
    const port =
      LocalRunEnv.PORTS.from + this.crypto.randomInt(LocalRunEnv.PORTS.count);
    const lines: Array<[string, string]> = [
      ["APP_SECRET", this.crypto.randomText(48)],
      ["SERVER_HOST", "127.0.0.1"],
      ["SERVER_PORT", String(port)],
      ["TEST_ACCOUNTS", await this.snapshot(projectId, personas)],
      // Empty rather than unset: a `.env` loader fills only what is unset,
      // and the gate is off unless both are non-empty.
      ["SITE_GATE_USERNAME", ""],
      ["SITE_GATE_PASSWORD", ""],
    ];
    return lines
      .map(([key, value]) => `export ${key}=${LocalRunEnv.quote(value)}`)
      .join("\n");
  }

  /**
   * One line per persona the run plays: its reference, its name, and the id
   * the POST fallback posts (Lore's persona id, never its number).
   */
  public static signInLines(personas: Persona[]): string {
    return (
      personas
        .map(
          (it) =>
            `- ${formatReference("persona", it.number)} ${it.name}: account "${it.id}"`,
        )
        .join("\n") || "- none: the use case has no actor"
    );
  }
}
