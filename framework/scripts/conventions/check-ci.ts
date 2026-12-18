import { readdirSync, readFileSync } from "node:fs";

/**
 * CI workflows that trigger on `workflow_run` with `cancel-in-progress: true`
 * must not share a concurrency group keyed on `github.ref` without
 * distinguishing `github.event_name`.
 */
export const checkCiConcurrency = (
  workflowDir = "../.github/workflows",
): string[] => {
  const violations: string[] = [];

  for (const file of readdirSync(workflowDir).sort()) {
    if (!file.endsWith(".yml") && !file.endsWith(".yaml")) continue;
    const path = `${workflowDir}/${file}`;
    const source = readFileSync(path, "utf8");

    const cancels = /^\s*cancel-in-progress:\s*true\s*$/m.test(source);
    const triggersOnWorkflowRun = /^\s{2}workflow_run:\s*$/m.test(source);
    if (!cancels || !triggersOnWorkflowRun) continue;

    const groupLine = /^concurrency:\n(?:\s*#.*\n)*\s*group:\s*(.+)$/m.exec(
      source,
    );
    if (!groupLine) {
      violations.push(
        `  ${path}\n    → cancels in progress and triggers on \`workflow_run\`,` +
          " but declares no top-level `concurrency.group`",
      );
      continue;
    }

    const group = groupLine[1];
    if (group.includes("github.ref") && !group.includes("github.event_name")) {
      violations.push(
        `  ${path}\n    → group ${group.trim()}\n` +
          "      keys on `github.ref` without distinguishing `workflow_run`",
      );
    }
  }

  return violations;
};

/**
 * Corepack must be installed explicitly, pinned, and AFTER `actions/setup-node`
 * (and `setup-node` must not use `cache: "yarn"`).
 */
export const checkCiSetup = (
  setupAction = "../.github/actions/setup/action.yml",
): string[] => {
  const setupSource = readFileSync(setupAction, "utf8")
    .split("\n")
    .filter((line) => !/^\s*#/.test(line))
    .join("\n");
  const violations: string[] = [];

  const nodeAt = setupSource.indexOf("actions/setup-node@");
  const corepackAt = setupSource.search(/corepack\s+enable/);

  if (nodeAt === -1) {
    violations.push(`  ${setupAction}\n    → no \`actions/setup-node\` step`);
  } else if (corepackAt !== -1 && corepackAt < nodeAt) {
    violations.push(
      `  ${setupAction}\n    → \`corepack enable\` runs before \`actions/setup-node\`,` +
        "\n      so it enables the runner image's corepack, not the pinned Node's",
    );
  }

  if (/^\s*cache:\s*["']?yarn["']?\s*$/m.test(setupSource)) {
    violations.push(
      `  ${setupAction}\n    → \`cache: yarn\` on setup-node runs yarn before corepack is installed`,
    );
  }

  if (corepackAt !== -1 && !/corepack@\d+\.\d+\.\d+/.test(setupSource)) {
    violations.push(
      `  ${setupAction}\n    → corepack is not pinned to an exact version`,
    );
  }

  return violations;
};
