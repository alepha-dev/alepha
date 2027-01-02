import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { VendorRemote } from "../../src/api/index.ts";
import { GitHistory } from "./codeRepo.ts";

/**
 * github.com, as folders of this machine: `https://github.com/acme/kit` is
 * the repository `<github>/acme/kit`. Everything else is the real class, git
 * included.
 */
export class LocalVendorRemote extends VendorRemote {
  public github = "";
  /**
   * The clones git was sent out for, one per fetch.
   */
  public readonly asked: string[] = [];

  /**
   * Set, the remote never answers a fetch, which is given this many
   * milliseconds. Every other git command keeps the limit it has.
   */
  public stalledMs?: number;

  protected override readonly protocols = "file";

  /**
   * A public repository to vendor, as the work copy its history is written in.
   */
  public publish(github: string, slug: string): GitHistory {
    this.github = github;
    const work = join(github, slug);
    mkdirSync(work, { recursive: true });
    const history = new GitHistory(work, work);
    history.git("config", "uploadpack.allowFilter", "true");
    return history;
  }

  protected override addressOf(remote: string): string {
    return pathToFileURL(
      join(this.github, remote.slice("https://github.com/".length)),
    ).href;
  }

  protected override async git(
    ...args: Parameters<VendorRemote["git"]>
  ): ReturnType<VendorRemote["git"]> {
    const [dir, command, options] = args;
    if (!options?.fetch) return await super.git(...args);
    this.asked.push(dir);
    if (this.stalledMs === undefined) return await super.git(...args);
    const { timeoutMs } = this;
    this.timeoutMs = this.stalledMs;
    try {
      // What git runs to read the folder, followed by the folder's path.
      const stalled = "remote.origin.uploadpack=sleep 600; :";
      return await super.git(dir, ["-c", stalled, ...command], options);
    } finally {
      this.timeoutMs = timeoutMs;
    }
  }
}
