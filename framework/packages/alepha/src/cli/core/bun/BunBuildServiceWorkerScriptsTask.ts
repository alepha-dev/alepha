import { $inject } from "alepha";

import { BuildServiceWorkerScriptsTask } from "../tasks/BuildServiceWorkerScriptsTask.ts";
import { BunBundler } from "./BunBundler.ts";

/**
 * The `$serviceWorker` scripts on `Bun.build`.
 */
export class BunBuildServiceWorkerScriptsTask extends BuildServiceWorkerScriptsTask {
  protected readonly bundler = $inject(BunBundler);

  protected override async link(root: string, path: string): Promise<string> {
    return await this.bundler.script({ root, entry: path, mode: "production" });
  }
}
