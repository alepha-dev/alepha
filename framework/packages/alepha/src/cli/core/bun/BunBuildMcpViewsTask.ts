import { resolve } from "node:path";

import { $inject } from "alepha";

import {
  BuildMcpViewsTask,
  type McpViewOutput,
} from "../tasks/BuildMcpViewsTask.ts";
import { BunBundler } from "./BunBundler.ts";

/**
 * The MCP Apps views on `Bun.build`, each one inlined into one document.
 */
export class BunBuildMcpViewsTask extends BuildMcpViewsTask {
  protected readonly bundler = $inject(BunBundler);

  protected override async bundle(
    root: string,
    source: string,
    styleSources: string[],
  ): Promise<McpViewOutput[]> {
    const entry = resolve(root, "alepha-mcp-view.js");
    const { outputs } = await this.bundler.build({
      root,
      side: "client",
      mode: "production",
      entrypoints: [entry],
      files: { [entry]: this.plugin.entryCode(source) },
      splitting: false,
      inlineAssets: true,
      styleSources,
    });
    const output: McpViewOutput["output"] = [];
    for (const it of outputs) {
      if (it.kind === "entry-point") {
        output.push({
          type: "chunk",
          fileName: it.path,
          code: await it.text(),
        });
      } else if (it.path.endsWith(".css")) {
        output.push({
          type: "asset",
          fileName: it.path,
          source: await it.text(),
        });
      }
    }
    return [{ output }];
  }
}
