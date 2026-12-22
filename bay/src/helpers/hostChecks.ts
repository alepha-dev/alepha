import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { AlephaError } from "alepha";

import { ProcessRunner } from "../runners/ProcessRunner.ts";
import { MODEL_PATTERN } from "./jobSpec.ts";

/**
 * The host's Claude settings must not win over a job's agent account. Claude
 * Code picks one credential in this order (lower wins): a cloud provider,
 * `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_API_KEY`, an `apiKeyHelper`,
 * `CLAUDE_CODE_OAUTH_TOKEN`, then `/login`. A job's environment is closed,
 * but Claude Code also reads an `env` block and an `apiKeyHelper` from the
 * jobs user's `~/.claude/settings.json` and the machine's managed settings:
 * one there that ranks above the account fails the job at its start.
 */
const CLAUDE_CREDENTIAL_RANK: Record<string, number> = {
  CLAUDE_CODE_USE_BEDROCK: 1,
  CLAUDE_CODE_USE_VERTEX: 1,
  CLAUDE_CODE_USE_FOUNDRY: 1,
  ANTHROPIC_AUTH_TOKEN: 2,
  ANTHROPIC_API_KEY: 3,
  apiKeyHelper: 4,
  CLAUDE_CODE_OAUTH_TOKEN: 5,
};

export const claudeSettingsFiles = (home: string): string[] => [
  join(home, ".claude", "settings.json"),
  process.platform === "darwin"
    ? "/Library/Application Support/ClaudeCode/managed-settings.json"
    : "/etc/claude-code/managed-settings.json",
];

/** Whether a settings value turns its variable on. */
export const settingSet = (value: unknown): boolean => {
  if (value === null || value === undefined) return false;
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const text = value.trim().toLowerCase();
    return text !== "" && text !== "0" && text !== "false";
  }
  return true;
};

/** Why the host's Claude settings would win over `accountEnv`, or undefined. */
export const claudeSettingsOverride = (
  files: string[],
  accountEnv: string,
): string | undefined => {
  const rank = CLAUDE_CREDENTIAL_RANK[accountEnv];
  if (rank === undefined) return undefined;
  for (const file of files) {
    let raw: string;
    try {
      raw = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    let settings: { env?: Record<string, unknown>; apiKeyHelper?: unknown };
    try {
      settings = JSON.parse(raw);
    } catch (error) {
      return `${file} does not parse (${(error as Error).message}): fix it, so nothing in it can sign Claude Code in instead of the job's agent account`;
    }
    const found: string[] = [];
    for (const [name, value] of Object.entries(settings.env ?? {})) {
      const r = CLAUDE_CREDENTIAL_RANK[name];
      if (r !== undefined && r <= rank && settingSet(value))
        found.push(`env.${name}`);
    }
    if (
      settingSet(settings.apiKeyHelper) &&
      CLAUDE_CREDENTIAL_RANK.apiKeyHelper! < rank
    ) {
      found.push("apiKeyHelper");
    }
    if (found.length > 0) {
      return `${file} sets ${found.sort().join(", ")}, which Claude Code would use instead of the job's agent account (${accountEnv}): remove it from that file`;
    }
  }
  return undefined;
};

const COPILOT_CONFIG_MAX = 1024 * 1024;

/** A Copilot config file: absent is undefined; `//` comment lines dropped. */
export const readCopilotJson = (path: string): unknown => {
  let info: ReturnType<typeof lstatSync>;
  try {
    info = lstatSync(path);
  } catch {
    return undefined;
  }
  if (!info.isFile()) throw new AlephaError("not a regular file");
  if (info.size > COPILOT_CONFIG_MAX)
    throw new AlephaError(`larger than ${COPILOT_CONFIG_MAX} bytes`);
  const body = readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => !line.trim().startsWith("//"))
    .join("\n")
    .trim();
  return body ? JSON.parse(body) : undefined;
};

const providerCount = (value: unknown): number => {
  if (Array.isArray(value)) return value.length;
  if (value && typeof value === "object") {
    const map = value as Record<string, unknown>;
    return "providers" in map
      ? providerCount(map.providers)
      : Object.keys(map).length;
  }
  return 0;
};

/**
 * Why the jobs user's Copilot config would run a job on another model
 * provider than Copilot's, or undefined.
 */
export const copilotProviderOverride = (dir: string): string | undefined => {
  const providers = join(dir, "providers.json");
  const settings = join(dir, "settings.json");
  const parse = (path: string) => {
    try {
      return { value: readCopilotJson(path) };
    } catch (error) {
      return {
        error: `${path} does not parse (${(error as Error).message}): fix it, so no model provider in it can run Copilot instead of the job's agent account`,
      };
    }
  };
  const p = parse(providers);
  if (p.error) return p.error;
  const n = providerCount(p.value);
  if (n > 0) {
    return `${providers} declares ${n} model provider(s), which Copilot could use instead of the job's agent account: remove them (copilot /model) or the file`;
  }
  const s = parse(settings);
  if (s.error) return s.error;
  const id = (s.value as { modelProviderId?: unknown } | undefined)
    ?.modelProviderId;
  if (typeof id === "string" && id && id !== "copilot") {
    return `${settings} sets modelProviderId "${id}", a provider Copilot would use instead of the job's agent account: remove it from that file`;
  }
  return undefined;
};

/** The MCP servers the jobs user's Copilot loads beside Lore's. */
export const copilotHostMcpServers = (dir: string): string[] => {
  try {
    const value = readCopilotJson(join(dir, "mcp-config.json")) as
      | { mcpServers?: Record<string, unknown> }
      | undefined;
    return Object.keys(value?.mcpServers ?? {}).sort();
  } catch {
    return [];
  }
};

export interface ToolQuota {
  label: string;
  group?: string;
  usedPercent: number;
  resetsAt?: string;
}

export interface ToolProbe {
  signedIn?: boolean;
  account?: string;
  quota?: ToolQuota[];
  models?: Array<{ id: string; label?: string }>;
}

const AGY_AUTH_FAILURE =
  /not logged in|not authenticated|unauthenticated|login required|please log in|no credentials|agy acp --login|authentication required|invalid_grant|sign in/;

/** `agy usage --json`: signed in with its quota, signed out, or unknown. */
export const parseAgyUsage = (
  stdout: string,
  stderr: string,
  code: number | null,
): ToolProbe => {
  let res: Record<string, any> | undefined;
  try {
    res = JSON.parse(stdout.trim());
  } catch {
    res = undefined;
  }
  if (code === 0 && res?.status === "SUCCESS") {
    const quota: ToolQuota[] = [];
    for (const group of res.command?.data?.groups ?? []) {
      const buckets: Array<Record<string, any>> = group.buckets ?? [];
      const ordered = [
        ...buckets.filter(
          (b) =>
            String(b.window ?? "")
              .trim()
              .toLowerCase() === "5h",
        ),
        ...buckets.filter(
          (b) =>
            String(b.window ?? "")
              .trim()
              .toLowerCase() !== "5h",
        ),
      ];
      for (const bucket of ordered) {
        if (quota.length >= 8) break;
        if (typeof bucket.remaining_fraction !== "number") continue;
        const remaining = Math.max(0, Math.min(1, bucket.remaining_fraction));
        const label = [bucket.window, bucket.name, bucket.id]
          .map((v) => String(v ?? "").trim())
          .find(Boolean);
        if (!label) continue;
        quota.push({
          label: ProcessRunner.cut(label, 40),
          group: ProcessRunner.cut(String(group.name ?? "").trim(), 40),
          usedPercent: Math.round((1 - remaining) * 100),
          resetsAt: ProcessRunner.cut(
            String(bucket.reset_time ?? "").trim(),
            40,
          ),
        });
      }
      if (quota.length >= 8) break;
    }
    return { signedIn: true, quota };
  }
  const combined =
    `${stdout}\n${stderr}\n${res?.error ?? ""}\n${res?.message ?? ""}`.toLowerCase();
  return AGY_AUTH_FAILURE.test(combined) ? { signedIn: false } : {};
};

/** `agy models`: one model per line, `id<TAB>label`. */
export const parseAgyModels = (stdout: string) => {
  const models: Array<{ id: string; label?: string }> = [];
  const seen = new Set<string>();
  for (const raw of stdout.split("\n")) {
    const line = raw.replace(/\r$/, "");
    if (!line.trim()) continue;
    const [first, ...rest] = line.split("\t");
    const id = (first ?? "").trim();
    if (!MODEL_PATTERN.test(id) || seen.has(id)) continue;
    seen.add(id);
    const label = rest.join("\t").trim();
    models.push(label ? { id, label: ProcessRunner.cut(label, 120) } : { id });
    if (models.length >= 64) break;
  }
  return models;
};

/** `codex login status`: signed in and how, signed out, or unknown. */
export const parseCodexStatus = (
  text: string,
  code: number | null,
): ToolProbe => {
  if (/^\s*Not logged in\b/m.test(text)) return { signedIn: false };
  const how = /^\s*Logged in using (.+?)\s*$/m.exec(text)?.[1];
  if (code !== 0 || !how) return {};
  return { signedIn: true, account: ProcessRunner.cut(how, 200) };
};

/**
 * `account/rateLimits/read` of Codex's app server: a window by its length
 * (`5h`, `weekly`), grouped by limit when the plan has more than Codex's own.
 */
export const parseCodexQuota = (result: unknown): ToolQuota[] | undefined => {
  const value = result as Record<string, any> | undefined;
  const limits: Array<Record<string, any>> = Object.values(
    value?.rateLimitsByLimitId ?? {},
  );
  if (limits.length === 0 && value?.rateLimits) limits.push(value.rateLimits);
  const quota: ToolQuota[] = [];
  for (const limit of limits) {
    const group = String(limit?.limitName ?? "").trim();
    for (const window of [limit?.primary, limit?.secondary]) {
      if (quota.length >= 8) return quota;
      if (typeof window?.usedPercent !== "number") continue;
      const minutes = window.windowDurationMins;
      if (typeof minutes !== "number" || minutes <= 0) continue;
      const resets =
        typeof window.resetsAt === "number"
          ? new Date(window.resetsAt * 1000)
          : undefined;
      quota.push({
        label:
          minutes === 7 * 24 * 60
            ? "weekly"
            : minutes % (24 * 60) === 0
              ? `${minutes / (24 * 60)}d`
              : `${Math.round(minutes / 60)}h`,
        ...(group ? { group: ProcessRunner.cut(group, 40) } : {}),
        usedPercent: Math.round(Math.max(0, Math.min(100, window.usedPercent))),
        ...(resets && Number.isFinite(resets.getTime())
          ? { resetsAt: resets.toISOString() }
          : {}),
      });
    }
  }
  return quota.length > 0 ? quota : undefined;
};

/** `model/list` of Codex's app server: the models shown to a user. */
export const parseCodexModels = (result: unknown) => {
  const models: Array<{ id: string; label?: string }> = [];
  const data = (result as Record<string, any> | undefined)?.data;
  for (const model of Array.isArray(data) ? data : []) {
    const id = String(model?.id ?? "");
    if (model?.hidden === true || !MODEL_PATTERN.test(id)) continue;
    const label = String(model.displayName ?? "").trim();
    models.push(label ? { id, label: ProcessRunner.cut(label, 120) } : { id });
    if (models.length >= 64) break;
  }
  return models.length > 0 ? models : undefined;
};

/**
 * The tools a job signs in with credentials Lore hands it, never the host's
 * own login (#Q5267): Claude and Copilot through the project's agent
 * account, `gh` through the job's own `GH_TOKEN`. Signed out on the host,
 * they are not a fault. Any other agent (Antigravity, Codex) signs in on the
 * host.
 */
export const ACCOUNT_FED_TOOLS: ReadonlySet<string> = new Set([
  "claude",
  "copilot",
  "gh",
]);

/** What a signed-out account-fed tool means, said as the default it is. */
export const noHostSignInReason = (name: string): string =>
  name === "gh"
    ? "no host sign-in (jobs get their own token)"
    : "no host sign-in (jobs use the project's agent account)";

/** The same, named: `claude: no host sign-in (...)`. */
export const noHostSignIn = (name: string): string =>
  `${name}: ${noHostSignInReason(name)}`;

export const signInCommand = (
  name: string,
  user: string,
  switchUser: boolean,
): string => {
  const as = switchUser ? `sudo -iu ${user} ` : "";
  switch (name) {
    case "antigravity":
      return `${as}agy acp --login`;
    case "claude":
      return `${as}claude auth login`;
    case "codex":
      return `${as}codex-acp cli login --device-auth`;
    case "cf":
      return `${as}cf auth login --no-browser`;
    default:
      return `${as}${name === "gh" ? "gh auth login" : name}`;
  }
};
