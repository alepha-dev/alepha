#!/usr/bin/env bun
import { resolve } from "node:path";

import { Alepha } from "alepha";
import { ConventionRunner, NoModuleCodeRule } from "alepha/cli";

/**
 * Enforces Alepha's `no-module-code` convention across all 13 Bay domain
 * directories (leaving `schemas/`, `errors/`, `helpers/`, `modules/`, and
 * `bin/` free to hold schema/error/module definitions and pure utilities).
 */
class BayNoModuleCodeRule extends NoModuleCodeRule {
  protected override readonly directories = [
    "apps",
    "backups",
    "stacks",
    "runners",
    "link",
    "ingress",
    "metrics",
    "upgrade",
    "control",
    "config",
    "daemon",
    "commands",
    "core",
  ];
}

const alepha = Alepha.create({
  env: {
    LOG_LEVEL: "error",
  },
}).with({
  provide: NoModuleCodeRule,
  use: BayNoModuleCodeRule,
});

const runner = alepha.inject(ConventionRunner);
await alepha.start();

const result = await runner.run({
  root: resolve(import.meta.dir, ".."),
  paths: ["src", "scripts"],
});

await alepha.stop();

if (result.findings.length > 0) {
  for (const finding of result.findings) {
    console.error(
      `${finding.file}:${finding.line} [${finding.rule}] ${finding.message}`,
    );
  }
  console.error(
    `conventions: ${result.findings.length} finding(s) across ${result.files} files`,
  );
  process.exit(1);
}

console.log(
  `conventions: ${result.files} files checked (${result.rules.length} rules), 0 findings`,
);
