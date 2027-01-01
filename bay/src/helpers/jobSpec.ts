import { isAbsolute, normalize } from "node:path";

import { type AgentAdapter, adapterFor } from "./adapters.ts";

/**
 * What a `job-run` asks this machine to run, pulled by command id. It is
 * structured on purpose and never an argument list: Bay builds the agent's
 * command line from these fields and the adapter the spec names, so a field
 * with a value this file does not accept refuses the whole job. Only the
 * source's `setup` is executed as written, as a CI job's steps are. A field
 * this Bay does not know refuses it too: a Lore that sends one is asking for
 * something this Bay would not do.
 */
export interface AgentJobSpec {
  kind: "agent";
  agent: string;
  agentAccount?: { env: string; value: string };
  model?: string;
  project?: string;
  workspace?: string;
  source?: JobSource;
  key?: string;
  /**
   * The run's API key, pinned to its project: the agent gets it as
   * `LORE_API_KEY`, with `LORE_URL`, so the `lore` CLI works in the run
   * without a login on this machine.
   */
  runKey?: string;
  mcpUrl?: string;
  output?: "json";
  session?: { id: string; resume?: boolean };
  prompt?: string;
  timeoutSeconds: number;
  idleSeconds?: number;
  github?: JobGitHub;
  lane?: JobLane;
}

export interface CheckJobSpec {
  kind: "check";
  agent: string;
  agentAccount?: { env: string; value: string };
  model?: string;
  project?: string;
  workspace?: string;
  source?: JobSource;
  key?: string;
  runKey?: string;
  mcpUrl?: string;
  output?: "json";
  session?: { id: string; resume?: boolean };
  prompt?: string;
  timeoutSeconds: number;
  idleSeconds?: number;
  github?: JobGitHub;
  lane?: JobLane;
}

export interface CiJobStepSpec {
  name: string;
  run: string;
  cwd?: string;
  env?: Record<string, string>;
  timeoutSeconds?: number;
}

export interface CiJobServiceSpec {
  name: string;
  image: string;
  ports: number[];
  env?: Record<string, string>;
}

export interface CiJobSpec {
  kind: "ci";
  project: string;
  repoSlug?: string;
  parentCommandId?: string;
  /**
   * It takes the whole write lane: it starts when no other write job runs,
   * and none starts while it runs (Lore #Q6816).
   */
  exclusive?: boolean;
  source: JobSource;
  steps: CiJobStepSpec[];
  env?: Record<string, string>;
  secrets?: Record<string, string>;
  cachePaths?: string[];
  services?: CiJobServiceSpec[];
  timeoutSeconds: number;
  github?: JobGitHub;
  lane?: JobLane;
}

export type JobSpec = AgentJobSpec | CheckJobSpec | CiJobSpec;

export interface JobSource {
  mode: "none" | "read" | "write";
  repository?: string;
  ref?: string;
  branch?: string;
  resume?: boolean;
  /**
   * The workspace's content is always rebuilt (Lore's landing run): a kept
   * worktree that cannot be resumed, its HEAD detached or on another
   * branch, is removed and made again instead of refusing the job.
   */
  disposable?: boolean;
  /**
   * The default branch's `lore.json` `setup` (Lore #Q5851), run in the
   * checkout before the agent starts: a write job's worktree every time, a
   * read job's shared tree once, before it is made read-only. Lore puts it
   * in the spec: Bay never reads `lore.json` from the checkout.
   */
  setup?: string;
}

export interface JobGitHub {
  token: string;
  expiresAt: string;
  botName: string;
  botEmail: string;
  /**
   * Another forge's credential (GitLab or Lore Git): its provider, the host
   * the git credential helper answers for, and the username it gives. Absent,
   * it is GitHub's App token (`github.com`, `x-access-token`).
   */
  provider?: "gitlab" | "lore";
  host?: string;
  username?: string;
}

export type JobLane = "write" | "read" | "chat";

export const JOB_LANES: JobLane[] = ["write", "read", "chat"];

export const MAX_JOB_SPEC_BYTES = 256 * 1024;
export const MAX_JOB_PROMPT = 128 * 1024;
export const MIN_JOB_TIMEOUT_SECONDS = 10;
export const MAX_JOB_TIMEOUT_SECONDS = 12 * 3600;
export const MAX_CHECK_TIMEOUT_SECONDS = 300;
export const MIN_JOB_IDLE_SECONDS = 60;
export const CHECK_PROMPT = "reply OK";

export const MODEL_PATTERN = /^[a-z0-9][a-z0-9.-]{0,79}(?:\[1m\])?$/;
export const NAME_PATTERN = /^[a-z0-9][a-z0-9_-]{0,62}$/;
const KEY_PATTERN = /^[A-Za-z0-9_-]{16,256}$/;
const SESSION_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ACCOUNT_VALUE_PATTERN = /^[\x21\x23-\x5b\x5d-\x7e]+$/;

const GITHUB_REPO =
  /^https:\/\/github\.com\/[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/;
const HTTPS_REMOTE =
  /^https:\/\/[A-Za-z0-9][A-Za-z0-9.-]{0,252}(?::[0-9]{1,5})?\/[A-Za-z0-9._~%+/-]{1,400}$/;
const HTTP_REMOTE =
  /^http:\/\/[A-Za-z0-9][A-Za-z0-9.-]{0,252}(?::[0-9]{1,5})?\/[A-Za-z0-9._~%+/-]{1,400}$/;
const SSH_REMOTE =
  /^ssh:\/\/(?:[A-Za-z0-9][A-Za-z0-9._-]{0,63}@)?[A-Za-z0-9][A-Za-z0-9.-]{0,252}(?::[0-9]{1,5})?\/[A-Za-z0-9._~%+/-]{1,400}$/;
const SCP_REMOTE =
  /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}@[A-Za-z0-9][A-Za-z0-9.-]{0,252}:[A-Za-z0-9._~%+/][A-Za-z0-9._~%+/-]{0,400}$/;
const REF_NAME = /^[A-Za-z0-9_][A-Za-z0-9._/-]{0,199}$/;
export const COMMIT_PATTERN = /^[0-9a-f]{40}$/;
export const PULL_REF = /^pull\/([1-9][0-9]{0,9})\/head$/;

const GITHUB_TOKEN = /^ghs_[A-Za-z0-9_.-]{20,}$/;
const BOT_NAME = /^[a-z0-9][a-z0-9-]{0,62}\[bot\]$/;
const BOT_EMAIL =
  /^[0-9]{0,20}\+?[a-z0-9][a-z0-9-]{0,62}\[bot\]@users\.noreply\.github\.com$/;

const SPEC_KEYS = new Set([
  "kind",
  "agent",
  "agentAccount",
  "model",
  "project",
  "workspace",
  "source",
  "key",
  "runKey",
  "mcpUrl",
  "output",
  "session",
  "prompt",
  "timeoutSeconds",
  "idleSeconds",
  "github",
  "lane",
]);
const CI_SPEC_KEYS = new Set([
  "kind",
  "project",
  "repoSlug",
  "parentCommandId",
  "exclusive",
  "source",
  "steps",
  "env",
  "secrets",
  "cachePaths",
  "services",
  "timeoutSeconds",
  "github",
  "lane",
]);
const CI_STEP_KEYS = new Set(["name", "run", "cwd", "env", "timeoutSeconds"]);
const CI_SERVICE_KEYS = new Set(["name", "image", "ports", "env"]);
const SOURCE_KEYS = new Set([
  "mode",
  "repository",
  "ref",
  "branch",
  "resume",
  "disposable",
  "setup",
]);
const GITHUB_KEYS = new Set([
  "token",
  "expiresAt",
  "botName",
  "botEmail",
  "provider",
  "host",
  "username",
]);

export const POSIX_ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
export const SERVICE_NAME_PATTERN = /^[a-z][a-z0-9_-]{0,31}$/;
export const OCI_IMAGE_PATTERN =
  /^(?:(?:localhost(?::\d{1,5})?|(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?\.)+[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?(?::\d{1,5})?|[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?:\d{1,5})\/)?[a-z0-9]+(?:(?:[._]|__|[-]+)[a-z0-9]+)*(?:\/[a-z0-9]+(?:(?:[._]|__|[-]+)[a-z0-9]+)*)*(?::[A-Za-z0-9_][A-Za-z0-9_.-]{0,127})?(?:@[a-z0-9]+(?:[+._-][a-z0-9]+)*:[0-9a-fA-F]{32,128})?$/;
export const MAX_CI_STEPS = 30;
export const MAX_CI_STEP_RUN_BYTES = 64 * 1024;
export const MAX_CI_CACHE_PATHS = 20;
export const MAX_CI_SERVICES = 8;

const RESERVED_ENV_EXACT = new Set([
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "LD_PRELOAD",
  "LD_LIBRARY_PATH",
]);
const RESERVED_ENV_PREFIXES = ["DYLD_", "GIT_CONFIG_", "BAY_"];

export const isReservedEnvName = (name: string): boolean =>
  RESERVED_ENV_EXACT.has(name) ||
  RESERVED_ENV_PREFIXES.some((prefix) => name.startsWith(prefix));

export const validImageRef = (value: string): boolean =>
  value.length > 0 &&
  value.length <= 255 &&
  !value.includes("..") &&
  OCI_IMAGE_PATTERN.test(value);

export const validRelativePath = (value: string): boolean => {
  if (!value || value.length > 256) return false;
  if (value.includes("\0") || value.includes("\\")) return false;
  if (value.startsWith("/") || isAbsolute(value)) return false;
  const segments = value.split("/");
  if (segments.some((seg) => seg === "" || seg === "." || seg === "..")) {
    return false;
  }
  return true;
};

import { JobSpecError } from "../errors/BayErrors.ts";

export { JobSpecError };

export const validRefName = (name: string): boolean =>
  REF_NAME.test(name) &&
  !["..", "//", "/.", ".lock/", "@{"].some((bad) => name.includes(bad)) &&
  !name.endsWith("/") &&
  !name.endsWith(".") &&
  !name.endsWith(".lock");

export const validRef = (ref: string): boolean =>
  COMMIT_PATTERN.test(ref) || PULL_REF.test(ref) || validRefName(ref);

export const validRepository = (
  repository: string,
  allowLocal = false,
  loreUrl?: string,
): boolean => {
  if (GITHUB_REPO.test(repository)) {
    const name = repository.slice(repository.lastIndexOf("/") + 1);
    return name !== "." && name !== ".." && !name.includes("..");
  }
  if (repository.startsWith("https://github.com/")) return false;
  if (
    HTTPS_REMOTE.test(repository) ||
    SSH_REMOTE.test(repository) ||
    SCP_REMOTE.test(repository)
  ) {
    return !repository.includes("..") && !repository.includes("::");
  }
  if (loreUrl && isSameOriginHttpRemote(repository, loreUrl)) return true;
  return (
    allowLocal && isAbsolute(repository) && normalize(repository) === repository
  );
};

/** Whether `repository` is an http(s) remote on the same origin as `loreUrl`. */
const isSameOriginRemote = (repository: string, loreUrl: string): boolean => {
  if (repository.includes("..") || repository.includes("::")) return false;
  try {
    const repo = new URL(repository);
    const lore = new URL(loreUrl);
    return (
      (repo.protocol === "http:" || repo.protocol === "https:") &&
      repo.protocol === lore.protocol &&
      !repo.username &&
      !repo.password &&
      repo.host.toLowerCase() === lore.host.toLowerCase()
    );
  } catch {
    return false;
  }
};

/** A plain-http remote on the Lore this bay links to: a Lore Git repository on a local Lore. */
const isSameOriginHttpRemote = (
  repository: string,
  loreUrl: string,
): boolean => {
  if (!HTTP_REMOTE.test(repository)) return false;
  return (
    isSameOriginRemote(repository, loreUrl) && repository.startsWith("http://")
  );
};

export const onGitHub = (repository: string, allowLocal = false): boolean =>
  GITHUB_REPO.test(repository) ||
  repository.startsWith("git@github.com:") ||
  repository.startsWith("ssh://git@github.com/") ||
  (allowLocal && isAbsolute(repository));

export const sourceMode = (source?: JobSource): JobSource["mode"] =>
  source?.mode ?? "none";

/** The lane a job runs in, each with its own limit. */
export const laneOf = (spec: JobSpec): JobLane => {
  if (spec.kind === "ci") return "write";
  if (spec.kind === "agent" && spec.lane) return spec.lane;
  if (spec.kind === "agent" && spec.source?.mode === "write") return "write";
  return "read";
};

const fail = (message: string): never => {
  throw new JobSpecError(message);
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const str = (value: unknown, field: string): string | undefined => {
  if (value === undefined) return undefined;
  if (typeof value !== "string") fail(`${field} is not a string`);
  return value as string;
};

const int = (value: unknown, field: string): number | undefined => {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value)) {
    fail(`${field} is not an integer`);
  }
  return value as number;
};

const parseStringRecord = (
  raw: unknown,
  field: string,
): Record<string, string> | undefined => {
  if (raw === undefined) return undefined;
  if (!isObject(raw)) fail(`${field} is not an object`);
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v !== "string") fail(`${field}.${k} is not a string`);
    out[k] = v as string;
  }
  return out;
};

const parseSource = (raw: unknown): JobSource | undefined => {
  if (raw === undefined) return undefined;
  if (!isObject(raw)) fail("source is not an object");
  const s = raw as Record<string, unknown>;
  for (const key of Object.keys(s)) {
    if (!SOURCE_KEYS.has(key)) fail(`the source has an unknown field "${key}"`);
  }
  return {
    mode: str(s.mode, "source.mode") as JobSource["mode"],
    repository: str(s.repository, "source.repository"),
    ref: str(s.ref, "source.ref"),
    branch: str(s.branch, "source.branch"),
    resume: s.resume === true,
    disposable: s.disposable === true,
    ...(s.setup !== undefined ? { setup: str(s.setup, "source.setup") } : {}),
  };
};

const parseGitHub = (raw: unknown): JobGitHub | undefined => {
  if (raw === undefined) return undefined;
  if (!isObject(raw)) fail("github is not an object");
  const g = raw as Record<string, unknown>;
  for (const key of Object.keys(g)) {
    if (!GITHUB_KEYS.has(key)) {
      fail(`github has an unknown field "${key}"`);
    }
  }
  if (
    g.provider === undefined &&
    (g.host !== undefined || g.username !== undefined)
  ) {
    fail("github.host and github.username require github.provider");
  }
  return {
    token: str(g.token, "github.token") ?? "",
    expiresAt: str(g.expiresAt, "github.expiresAt") ?? "",
    botName: str(g.botName, "github.botName") ?? "",
    botEmail: str(g.botEmail, "github.botEmail") ?? "",
    ...(g.provider !== undefined
      ? {
          provider: str(g.provider, "github.provider") as "gitlab" | "lore",
          host: str(g.host, "github.host") ?? "",
          username: str(g.username, "github.username") ?? "",
        }
      : {}),
  };
};

const parseCiJobSpec = (
  body: Record<string, unknown>,
  loreUrl: string,
  allowLocalRepositories: boolean,
): CiJobSpec => {
  for (const key of Object.keys(body)) {
    if (key !== "id" && !CI_SPEC_KEYS.has(key)) {
      fail(`the job spec is not one this bay reads: unknown field "${key}"`);
    }
  }
  if (!Array.isArray(body.steps)) fail("steps must be an array");
  const steps: CiJobStepSpec[] = (body.steps as unknown[]).map((raw, idx) => {
    if (!isObject(raw)) fail(`steps[${idx}] is not an object`);
    const s = raw as Record<string, unknown>;
    for (const key of Object.keys(s)) {
      if (!CI_STEP_KEYS.has(key)) {
        fail(`steps[${idx}] has an unknown field "${key}"`);
      }
    }
    return {
      name: str(s.name, `steps[${idx}].name`) ?? "",
      run: str(s.run, `steps[${idx}].run`) ?? "",
      cwd: str(s.cwd, `steps[${idx}].cwd`),
      env: parseStringRecord(s.env, `steps[${idx}].env`),
      timeoutSeconds: int(s.timeoutSeconds, `steps[${idx}].timeoutSeconds`),
    };
  });
  let cachePaths: string[] | undefined;
  if (body.cachePaths !== undefined) {
    if (!Array.isArray(body.cachePaths)) fail("cachePaths must be an array");
    cachePaths = (body.cachePaths as unknown[]).map((v, idx) => {
      const p = str(v, `cachePaths[${idx}]`);
      if (p === undefined) fail(`cachePaths[${idx}] is not a string`);
      return p!;
    });
  }
  let services: CiJobServiceSpec[] | undefined;
  if (body.services !== undefined) {
    if (!Array.isArray(body.services)) fail("services must be an array");
    services = (body.services as unknown[]).map((raw, idx) => {
      if (!isObject(raw)) fail(`services[${idx}] is not an object`);
      const s = raw as Record<string, unknown>;
      for (const key of Object.keys(s)) {
        if (!CI_SERVICE_KEYS.has(key)) {
          fail(`services[${idx}] has an unknown field "${key}"`);
        }
      }
      if (!Array.isArray(s.ports)) {
        fail(`services[${idx}].ports must be an array`);
      }
      const ports = (s.ports as unknown[]).map((p, pidx) => {
        const port = int(p, `services[${idx}].ports[${pidx}]`);
        if (port === undefined)
          fail(`services[${idx}].ports[${pidx}] is not an integer`);
        return port!;
      });
      return {
        name: str(s.name, `services[${idx}].name`) ?? "",
        image: str(s.image, `services[${idx}].image`) ?? "",
        ports,
        env: parseStringRecord(s.env, `services[${idx}].env`),
      };
    });
  }
  const source = parseSource(body.source);
  if (!source) fail("a ci job carries a source");
  if (body.exclusive !== undefined && typeof body.exclusive !== "boolean") {
    fail("exclusive is not a boolean");
  }
  const spec: CiJobSpec = {
    kind: "ci",
    project: str(body.project, "project") ?? "",
    repoSlug: str(body.repoSlug, "repoSlug"),
    parentCommandId: str(body.parentCommandId, "parentCommandId"),
    ...(body.exclusive === true ? { exclusive: true } : {}),
    source: source!,
    steps,
    env: parseStringRecord(body.env, "env"),
    secrets: parseStringRecord(body.secrets, "secrets"),
    cachePaths,
    services,
    timeoutSeconds: int(body.timeoutSeconds, "timeoutSeconds") ?? 0,
    github: parseGitHub(body.github),
    lane: str(body.lane, "lane") as JobLane | undefined,
  };
  validateSpec(spec, loreUrl, allowLocalRepositories);
  return spec;
};

/**
 * Decode and validate a pulled spec against the Lore this machine is linked
 * to: every URL in it must be on that origin, since the job key goes to Lore
 * and to nothing else. Lore's own `id` is read and dropped.
 */
export const parseJobSpec = (
  raw: unknown,
  loreUrl: string,
  options: { allowLocalRepositories?: boolean } = {},
): JobSpec => {
  if (!isObject(raw)) fail("the job spec is not an object");
  const body = raw as Record<string, unknown>;
  const kind = str(body.kind, "kind");
  if (kind === "ci") {
    return parseCiJobSpec(
      body,
      loreUrl,
      Boolean(options.allowLocalRepositories),
    );
  }
  for (const key of Object.keys(body)) {
    if (key !== "id" && !SPEC_KEYS.has(key)) {
      fail(`the job spec is not one this bay reads: unknown field "${key}"`);
    }
  }
  const spec: AgentJobSpec | CheckJobSpec = {
    kind: kind as "agent" | "check",
    agent: str(body.agent, "agent") ?? "",
    model: str(body.model, "model"),
    project: str(body.project, "project"),
    workspace: str(body.workspace, "workspace"),
    key: str(body.key, "key"),
    runKey: str(body.runKey, "runKey"),
    mcpUrl: str(body.mcpUrl, "mcpUrl"),
    output: str(body.output, "output") as "json" | undefined,
    prompt: str(body.prompt, "prompt"),
    timeoutSeconds: int(body.timeoutSeconds, "timeoutSeconds") ?? 0,
    idleSeconds: int(body.idleSeconds, "idleSeconds"),
    lane: str(body.lane, "lane") as JobLane | undefined,
  };
  if (body.agentAccount !== undefined) {
    const account = body.agentAccount;
    if (!isObject(account)) fail("agentAccount is not an object");
    const a = account as Record<string, unknown>;
    spec.agentAccount = {
      env: str(a.env, "agentAccount.env") ?? "",
      value: str(a.value, "agentAccount.value") ?? "",
    };
  }
  if (body.session !== undefined) {
    if (!isObject(body.session)) fail("session is not an object");
    const s = body.session as Record<string, unknown>;
    spec.session = {
      id: str(s.id, "session.id") ?? "",
      resume: s.resume === true,
    };
  }
  spec.source = parseSource(body.source);
  spec.github = parseGitHub(body.github);
  validateSpec(spec, loreUrl, options.allowLocalRepositories);
  return spec;
};

export const validateSpec = (
  spec: JobSpec,
  loreUrl: string,
  allowLocalRepositories = false,
): void => {
  if (spec.kind === "ci") {
    validateCi(spec, loreUrl, allowLocalRepositories);
    return;
  }
  const adapter = adapterFor(spec.agent);
  validateAccount(spec.agentAccount, adapter);
  if (spec.model && !MODEL_PATTERN.test(spec.model)) {
    fail(`"${spec.model}" is not a model name this bay passes to an agent`);
  }
  if (spec.kind === "agent") {
    validateAgent(spec, adapter, loreUrl, allowLocalRepositories);
    return;
  }
  if (spec.kind === "check") {
    if (adapter.acp) {
      fail(
        `${adapter.name} runs no check: its host status comes from the inventory`,
      );
    }
    const extra =
      spec.project ||
      spec.workspace ||
      spec.key ||
      spec.runKey ||
      spec.mcpUrl ||
      spec.prompt ||
      spec.source ||
      spec.output ||
      spec.session ||
      spec.github ||
      spec.lane ||
      spec.agentAccount ||
      spec.idleSeconds;
    if (extra) {
      fail(
        "a check carries no workspace, source, key, MCP URL, prompt, lane, agent account or idle window",
      );
    }
    if (
      spec.timeoutSeconds < MIN_JOB_TIMEOUT_SECONDS ||
      spec.timeoutSeconds > MAX_CHECK_TIMEOUT_SECONDS
    ) {
      fail(
        `a check's timeoutSeconds ${spec.timeoutSeconds} is outside ${MIN_JOB_TIMEOUT_SECONDS} to ${MAX_CHECK_TIMEOUT_SECONDS}`,
      );
    }
    return;
  }
  fail(
    `unknown job kind "${(spec as { kind: string }).kind}": this bay runs agent, check and ci jobs`,
  );
};

const validateEnvRecord = (
  record: Record<string, string> | undefined,
  field: string,
): void => {
  if (!record) return;
  for (const [key, value] of Object.entries(record)) {
    if (!POSIX_ENV_NAME.test(key)) {
      fail(`${field}.${key} is not a valid POSIX environment variable name`);
    }
    if (isReservedEnvName(key)) {
      fail(`${field}.${key} is a reserved environment variable name`);
    }
    if (value.includes("\0")) {
      fail(`${field}.${key} holds a NUL byte`);
    }
  }
};

const validateCi = (
  spec: CiJobSpec,
  loreUrl: string,
  allowLocalRepositories = false,
): void => {
  if (!NAME_PATTERN.test(spec.project)) {
    fail(`the project "${spec.project}" is not a directory name this bay uses`);
  }
  if (spec.repoSlug !== undefined && !NAME_PATTERN.test(spec.repoSlug)) {
    fail(
      `the repoSlug "${spec.repoSlug}" is not a directory name this bay uses`,
    );
  }
  if (
    spec.parentCommandId !== undefined &&
    !SESSION_PATTERN.test(spec.parentCommandId)
  ) {
    fail("parentCommandId must be a lowercase uuid");
  }
  if (spec.exclusive && spec.parentCommandId) {
    fail("a job in its parent's slot cannot be exclusive");
  }
  if (spec.lane && spec.lane !== "write") {
    fail(`a ci job runs in the write lane, not "${spec.lane}"`);
  }
  if (
    spec.timeoutSeconds < MIN_JOB_TIMEOUT_SECONDS ||
    spec.timeoutSeconds > MAX_JOB_TIMEOUT_SECONDS
  ) {
    fail(
      `timeoutSeconds ${spec.timeoutSeconds} is outside ${MIN_JOB_TIMEOUT_SECONDS} to ${MAX_JOB_TIMEOUT_SECONDS}`,
    );
  }
  if (spec.source.mode === "none") {
    fail("a ci job requires a git source");
  }
  validateSource(spec.source, allowLocalRepositories, loreUrl, spec.github);
  validateGitHub(spec.github);
  validateEnvRecord(spec.env, "env");
  validateEnvRecord(spec.secrets, "secrets");
  if (spec.steps.length === 0 || spec.steps.length > MAX_CI_STEPS) {
    fail(`a ci job must have 1 to ${MAX_CI_STEPS} steps`);
  }
  for (let i = 0; i < spec.steps.length; i++) {
    const step = spec.steps[i]!;
    if (
      !step.name.trim() ||
      step.name.length > 200 ||
      /[\r\n\0]/.test(step.name)
    ) {
      fail(`steps[${i}].name is invalid`);
    }
    if (!step.run.trim() || step.run.includes("\0")) {
      fail(`steps[${i}].run is empty or contains a NUL byte`);
    }
    if (Buffer.byteLength(step.run) > MAX_CI_STEP_RUN_BYTES) {
      fail(`steps[${i}].run exceeds ${MAX_CI_STEP_RUN_BYTES} bytes`);
    }
    if (step.cwd !== undefined && !validRelativePath(step.cwd)) {
      fail(`steps[${i}].cwd "${step.cwd}" must be a relative workspace path`);
    }
    validateEnvRecord(step.env, `steps[${i}].env`);
    if (
      step.timeoutSeconds !== undefined &&
      (step.timeoutSeconds < 1 || step.timeoutSeconds > MAX_JOB_TIMEOUT_SECONDS)
    ) {
      fail(
        `steps[${i}].timeoutSeconds ${step.timeoutSeconds} is outside 1 to ${MAX_JOB_TIMEOUT_SECONDS}`,
      );
    }
  }
  if (spec.cachePaths) {
    if (spec.cachePaths.length > MAX_CI_CACHE_PATHS) {
      fail(`cachePaths exceeds ${MAX_CI_CACHE_PATHS} entries`);
    }
    for (let i = 0; i < spec.cachePaths.length; i++) {
      if (!validRelativePath(spec.cachePaths[i]!)) {
        fail(
          `cachePaths[${i}] "${spec.cachePaths[i]}" must be a relative workspace path`,
        );
      }
    }
  }
  if (spec.services) {
    if (spec.services.length > MAX_CI_SERVICES) {
      fail(`services exceeds ${MAX_CI_SERVICES} entries`);
    }
    const seen = new Set<string>();
    for (let i = 0; i < spec.services.length; i++) {
      const svc = spec.services[i]!;
      if (!SERVICE_NAME_PATTERN.test(svc.name)) {
        fail(`services[${i}].name "${svc.name}" is invalid`);
      }
      if (seen.has(svc.name)) {
        fail(`duplicate service name "${svc.name}"`);
      }
      seen.add(svc.name);
      if (!validImageRef(svc.image)) {
        fail(`services[${i}].image "${svc.image}" is invalid`);
      }
      if (svc.ports.length === 0 || svc.ports.length > 16) {
        fail(`services[${i}].ports must list 1 to 16 ports`);
      }
      for (const port of svc.ports) {
        if (port < 1 || port > 65535) {
          fail(`services[${i}].ports contains invalid port ${port}`);
        }
      }
      validateEnvRecord(svc.env, `services[${i}].env`);
    }
  }
};

const validateAccount = (
  account: AgentJobSpec["agentAccount"],
  adapter: AgentAdapter,
): void => {
  if (!account) return;
  if (adapter.accountEnv.length === 0) {
    fail(`${adapter.name} takes no agent account: it signs in on the host`);
  }
  if (!adapter.accountEnv.includes(account.env)) {
    fail(
      `the agent account's variable "${account.env}" is not one ${adapter.name} reads (${adapter.accountEnv.join(", ")})`,
    );
  }
  if (
    account.value.length < 16 ||
    account.value.length > 4096 ||
    !ACCOUNT_VALUE_PATTERN.test(account.value)
  ) {
    fail(
      "the agent account's value is not a credential this bay passes to an agent",
    );
  }
};

const validateAgent = (
  spec: AgentJobSpec,
  adapter: AgentAdapter,
  loreUrl: string,
  allowLocalRepositories = false,
): void => {
  if (!NAME_PATTERN.test(spec.project ?? "")) {
    fail(`the project "${spec.project}" is not a directory name this bay uses`);
  }
  if (!NAME_PATTERN.test(spec.workspace ?? "")) {
    fail(
      `the workspace "${spec.workspace}" is not a directory name this bay uses`,
    );
  }
  if (!KEY_PATTERN.test(spec.key ?? "")) fail("an agent job carries a job key");
  if (spec.runKey !== undefined && !KEY_PATTERN.test(spec.runKey)) {
    fail("the run key is not a credential this bay passes to an agent");
  }
  sameOrigin(spec.mcpUrl ?? "", loreUrl, "the MCP URL");
  const prompt = spec.prompt ?? "";
  if (!prompt.trim()) fail("an agent job carries a prompt");
  if (Buffer.byteLength(prompt) > MAX_JOB_PROMPT) {
    fail(
      `the prompt is ${Buffer.byteLength(prompt)} bytes, over the ${MAX_JOB_PROMPT} this bay passes to an agent`,
    );
  }
  if (prompt.includes("\0")) fail("the prompt holds a NUL byte");
  if (
    spec.timeoutSeconds < MIN_JOB_TIMEOUT_SECONDS ||
    spec.timeoutSeconds > MAX_JOB_TIMEOUT_SECONDS
  ) {
    fail(
      `timeoutSeconds ${spec.timeoutSeconds} is outside ${MIN_JOB_TIMEOUT_SECONDS} to ${MAX_JOB_TIMEOUT_SECONDS}`,
    );
  }
  if (
    spec.idleSeconds &&
    (spec.idleSeconds < MIN_JOB_IDLE_SECONDS ||
      spec.idleSeconds > MAX_JOB_TIMEOUT_SECONDS)
  ) {
    fail(
      `idleSeconds ${spec.idleSeconds} is outside ${MIN_JOB_IDLE_SECONDS} to ${MAX_JOB_TIMEOUT_SECONDS}`,
    );
  }
  validateSource(spec.source, allowLocalRepositories, loreUrl, spec.github);
  if (spec.output && spec.output !== "json") {
    fail(`unknown output "${spec.output}": this bay prints json or the stream`);
  }
  if (spec.output === "json" && !adapter.json) {
    fail(`${adapter.name} runs no JSON run`);
  }
  if (spec.session && !adapter.sessions)
    fail(`${adapter.name} runs no session`);
  if (spec.session && !SESSION_PATTERN.test(spec.session.id)) {
    fail("a session id is a lowercase uuid");
  }
  validateGitHub(spec.github);
  const mode = sourceMode(spec.source);
  if (spec.github && mode === "none") {
    fail("a job with no source carries no GitHub token");
  }
  if (spec.lane && !JOB_LANES.includes(spec.lane)) {
    fail(
      `unknown lane "${spec.lane}": this bay runs write, read and chat jobs`,
    );
  }
  if (spec.lane === "read" && mode === "write") {
    fail("a job with a write source runs in the write lane");
  }
  if (spec.lane === "chat") {
    if (spec.output === "json") fail("a chat job runs as a stream, not json");
    if (!spec.session) fail("a chat job carries a session");
    if (!adapter.messages || !adapter.sessions) {
      fail(
        `${adapter.name} cannot run a chat job: it needs sessions and stdin messages`,
      );
    }
  }
};

export const validateSource = (
  source?: JobSource,
  allowLocal = false,
  loreUrl?: string,
  github?: JobGitHub,
): void => {
  if (!source) return;
  if (source.mode === "none") {
    if (source.repository || source.ref || source.branch) {
      fail("a none source names no repository, ref or branch");
    }
    return;
  }
  if (source.mode !== "read" && source.mode !== "write") {
    fail(
      `unknown source mode "${source.mode}": this bay prepares none, read and write`,
    );
  }
  const repository = source.repository ?? "";
  if (!validRepository(repository, allowLocal, loreUrl)) {
    fail(
      `"${repository}" is not a git remote this bay clones (https://..., ssh://... or user@host:path)`,
    );
  }
  const ref = source.ref ?? "";
  if (ref && !validRef(ref)) {
    fail(`"${ref}" is not a branch, a tag, a commit or pull/<n>/head`);
  }
  const onLore =
    github?.provider === "lore" ||
    (Boolean(loreUrl) && isSameOriginRemote(repository, loreUrl!));
  if (PULL_REF.test(ref) && !onGitHub(repository, allowLocal) && !onLore) {
    fail(
      `${ref} is a pull request ref, and ${repository} is not on GitHub or Lore`,
    );
  }
  const branch = source.branch ?? "";
  if (source.mode === "write" && !branch && !PULL_REF.test(ref)) {
    fail("a write source names its branch");
  }
  if (source.mode === "read" && branch) fail("a read source names no branch");
  if (source.resume && (source.mode !== "write" || !branch)) {
    fail("only a write source on a named branch resumes");
  }
  if (source.disposable && (source.mode !== "write" || !branch)) {
    fail("only a write source on a named branch is disposable");
  }
  if (source.setup !== undefined) {
    if (!source.setup.trim() || source.setup.length > 4096) {
      fail("source.setup is empty or longer than 4096 characters");
    }
  }
  if (branch && (!validRefName(branch) || branch.startsWith("pull/"))) {
    fail(`"${branch}" is not a branch name this bay makes`);
  }
};

const FORGE_HOST = /^[A-Za-z0-9][A-Za-z0-9.-]{0,252}(?::[0-9]{1,5})?$/;
const FORGE_TOKEN = /^[\x21\x23-\x26\x28-\x5b\x5d-\x7e]{16,4096}$/;
const FORGE_USERNAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const FORGE_BOT_NAME = /^[A-Za-z0-9][A-Za-z0-9._ -]{0,99}$/;
const FORGE_BOT_EMAIL = /^[A-Za-z0-9._+-]{1,64}@[A-Za-z0-9.-]{1,253}$/;

export const validateGitHub = (github?: JobGitHub): void => {
  if (!github) return;
  if (github.provider !== undefined) {
    if (github.provider !== "gitlab" && github.provider !== "lore") {
      fail(`"${github.provider}" is not a forge this bay takes a token for`);
    }
    if (!FORGE_HOST.test(github.host ?? "")) {
      fail("the forge token's host is not a host name");
    }
    if (!FORGE_TOKEN.test(github.token)) {
      fail("the forge token is not a token");
    }
    if (!FORGE_USERNAME.test(github.username ?? "")) {
      fail("the forge token's username is not a username");
    }
    if (Number.isNaN(Date.parse(github.expiresAt))) {
      fail("the forge token's expiry is not a time");
    }
    if (
      !FORGE_BOT_NAME.test(github.botName) ||
      !FORGE_BOT_EMAIL.test(github.botEmail)
    ) {
      fail("the forge bot identity is not a name and an address");
    }
    return;
  }
  if (github.token.length > 4096 || !GITHUB_TOKEN.test(github.token)) {
    fail("the GitHub token is not an installation token");
  }
  if (Number.isNaN(Date.parse(github.expiresAt))) {
    fail("the GitHub token's expiry is not a time");
  }
  if (!BOT_NAME.test(github.botName) || !BOT_EMAIL.test(github.botEmail)) {
    fail("the GitHub bot identity is not an App's bot");
  }
};

const sameOrigin = (raw: string, loreUrl: string, what: string): void => {
  let url: URL;
  let lore: URL;
  try {
    url = new URL(raw);
  } catch {
    return fail(`${what}: "${raw}" is not an http(s) URL`);
  }
  try {
    lore = new URL(loreUrl);
  } catch {
    return fail(`${what}: the Lore URL "${loreUrl}" does not parse`);
  }
  if (
    (url.protocol !== "https:" && url.protocol !== "http:") ||
    url.username ||
    url.password
  ) {
    fail(`${what}: "${raw}" is not an http(s) URL`);
  }
  if (
    url.protocol !== lore.protocol ||
    url.host.toLowerCase() !== lore.host.toLowerCase()
  ) {
    fail(
      `${what}: "${raw}" is not on ${lore.origin}, the Lore this bay is linked to`,
    );
  }
};
