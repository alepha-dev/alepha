import { $inject } from "alepha";
import { FileSystemProvider } from "alepha/system";

import type { BuildManifest } from "../schemas/buildManifest.ts";

/**
 * One slice of a build, as its manifest lists it.
 */
export type BuiltSlice = BuildManifest["runtimes"][number];

/**
 * How a built server is started on this machine: what `alepha e2e` and
 * `alepha preview` both need to know of a `dist/`.
 */
export class BuiltServer {
  protected readonly fs = $inject(FileSystemProvider);

  /**
   * The first slice this machine can spawn, or none for a static build and
   * one for Workers alone. Declared order is the decision: see `BuildSlices`.
   */
  public slice(manifest: BuildManifest): BuiltSlice | undefined {
    return manifest.runtimes.find((it) => this.spawns(it.runtime));
  }

  /**
   * Whether a runtime is a process of this machine, rather than a Worker or
   * files.
   */
  public spawns(runtime: string): boolean {
    return runtime === "node" || runtime === "bun";
  }

  /**
   * The command that starts a slice from the app's root, where the server
   * finds `dist/public` and `migrations/`.
   *
   * `--no-env-file`: Bun reads the `.env` files by itself, `.env.production`
   * included once `NODE_ENV` says so.
   */
  public command(slice: BuiltSlice, dist: string): string {
    const entry = `${dist}/${slice.entry}`;
    return slice.runtime === "bun"
      ? `bun --no-env-file "${entry}"`
      : `node "${entry}"`;
  }

  /**
   * What the server needs to know of where it runs, whatever the app.
   */
  public env(port: number): Record<string, string> {
    return { NODE_ENV: "production", SERVER_PORT: String(port) };
  }

  /**
   * The databases an app runs on. One that lists none in its config keeps
   * those it has migrations for.
   */
  public async dialects(
    root: string,
    manifest: BuildManifest,
  ): Promise<string[]> {
    if (manifest.dialects) {
      return manifest.dialects;
    }
    const has = (dialect: string) =>
      this.fs.exists(this.fs.join(root, "migrations", dialect));
    return (await has("postgres")) && !(await has("sqlite"))
      ? ["postgres"]
      : ["sqlite", "postgres"];
  }
}
