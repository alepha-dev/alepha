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
    if (args[2]?.fetch) this.asked.push(args[0]);
    return await super.git(...args);
  }
}
