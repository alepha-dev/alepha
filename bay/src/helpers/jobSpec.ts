import { isAbsolute, normalize } from "node:path";

import { type AgentAdapter, adapterFor } from "./adapters.ts";

/**
 * What a `job-run` asks this machine to run, pulled by command id. It is
 * structured on purpose and never an argument list: Bay builds the command
 * line from these fields and the adapter the spec names, so a field with a
 * value this file does not accept refuses the whole job, and nothing Lore
 * sends is executed as written. A field this Bay does not know refuses it
 * too: a Lore that sends one is asking for something this Bay would not do.
 */
export interface JobSpec {
  kind: "agent" | "check";
  agent: string;
  agentAccount?: { env: string; value: string };
  model?: string;
  project?: string;
  workspace?: string;
  source?: JobSource;
  key?: string;
  mcpUrl?: string;
  output?: "json";
  session?: { id: string; resume?: boolean };
  prompt?: string;
  timeoutSeconds: number;
  idleSeconds?: number;
  github?: JobGitHub;
  lane?: JobLane;
}

export interface JobSource {
  mode: "none" | "read" | "write";
  repository?: string;
  ref?: string;
  branch?: string;
  resume?: boolean;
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
  "mcpUrl",
  "output",
  "session",
  "prompt",
  "timeoutSeconds",
  "idleSeconds",
  "github",
  "lane",
]);
const SOURCE_KEYS = new Set(["mode", "repository", "ref", "branch", "resume"]);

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
  for (const key of Object.keys(body)) {
    if (key !== "id" && !SPEC_KEYS.has(key)) {
      fail(`the job spec is not one this bay reads: unknown field "${key}"`);
    }
  }
  const spec: JobSpec = {
    kind: str(body.kind, "kind") as JobSpec["kind"],
    agent: str(body.agent, "agent") ?? "",
    model: str(body.model, "model"),
    project: str(body.project, "project"),
    workspace: str(body.workspace, "workspace"),
    key: str(body.key, "key"),
    mcpUrl: str(body.mcpUrl, "mcpUrl"),
    output: str(body.output, "output") as JobSpec["output"],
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
  if (body.source !== undefined) {
    if (!isObject(body.source)) fail("source is not an object");
    const s = body.source as Record<string, unknown>;
    for (const key of Object.keys(s)) {
      if (!SOURCE_KEYS.has(key))
        fail(`the source has an unknown field "${key}"`);
    }
    spec.source = {
      mode: str(s.mode, "source.mode") as JobSource["mode"],
      repository: str(s.repository, "source.repository"),
      ref: str(s.ref, "source.ref"),
      branch: str(s.branch, "source.branch"),
      resume: s.resume === true,
    };
  }
  if (body.github !== undefined) {
    if (!isObject(body.github)) fail("github is not an object");
    const g = body.github as Record<string, unknown>;
    spec.github = {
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
  }
  validateSpec(spec, loreUrl, options.allowLocalRepositories);
  return spec;
};

export const validateSpec = (
  spec: JobSpec,
  loreUrl: string,
  allowLocalRepositories = false,
): void => {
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
  fail(`unknown job kind "${spec.kind}": this bay runs agent and check jobs`);
};

const validateAccount = (
  account: JobSpec["agentAccount"],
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
  spec: JobSpec,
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
    if (mode === "write") fail("a chat job cannot take a write source");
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
