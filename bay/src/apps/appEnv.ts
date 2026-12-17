import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * An app instance's `.env`. Bay owns the keys below and rewrites them on
 * every deploy; everything else belongs to the app's owner and survives a
 * redeploy untouched. The list matches Lore's `BAY_OWNED_SECRET_KEYS`: a
 * secret set never carries one, and Bay refuses one anyway.
 */
export const BAY_OWNED_KEYS = [
  "NODE_ENV",
  "DATABASE_URL",
  "APP_SECRET",
  "STORAGE_PATH",
  "DATA_DIR",
  "SERVER_PORT",
  "SERVER_HOST",
  "APP_NAME",
  "S3_ENDPOINT",
  "S3_BUCKET_NAME",
  "S3_ACCESS_KEY_ID",
  "S3_SECRET_ACCESS_KEY",
  "S3_REGION",
  "S3_KEY_PREFIX",
];

export const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;
export const MAX_ENV_VALUE = 1024 * 1024;

export const isBayOwned = (key: string): boolean =>
  BAY_OWNED_KEYS.includes(key);

export const quoteEnvValue = (value: string): string =>
  `"${value
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("\n", "\\n")
    .replaceAll("\r", "\\r")
    .replaceAll("\t", "\\t")}"`;

export const unquoteEnvValue = (value: string): string => {
  if (value.length >= 2 && value.startsWith("'") && value.endsWith("'"))
    return value.slice(1, -1);
  if (value.length < 2 || !value.startsWith('"') || !value.endsWith('"'))
    return value;
  const inner = value.slice(1, -1);
  let out = "";
  for (let i = 0; i < inner.length; i++) {
    if (inner[i] !== "\\" || i + 1 >= inner.length) {
      out += inner[i];
      continue;
    }
    i++;
    out += { n: "\n", r: "\r", t: "\t" }[inner[i]!] ?? inner[i];
  }
  return out;
};

export const loadEnvFile = (path: string): Record<string, string> => {
  const env: Record<string, string> = {};
  if (!existsSync(path)) return env;
  for (const raw of readFileSync(path, "utf8").split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 0) continue;
    env[line.slice(0, eq).trim()] = unquoteEnvValue(line.slice(eq + 1).trim());
  }
  return env;
};

/** Written whole to a temporary file, 0600, then renamed over. */
export const writeEnvFile = (
  path: string,
  env: Record<string, string>,
): void => {
  const lines = [
    "# Managed by Bay. Keys below are Bay-owned; anything else is yours.",
    `# Bay-owned: ${BAY_OWNED_KEYS.join(", ")}`,
    "",
    ...Object.keys(env)
      .sort()
      .map((k) => `${k}=${quoteEnvValue(env[k]!)}`),
  ];
  const tmp = join(
    dirname(path),
    `.env-${process.pid}-${randomBytes(6).toString("hex")}.tmp`,
  );
  writeFileSync(tmp, `${lines.join("\n")}\n`, { mode: 0o600 });
  renameSync(tmp, path);
};

/**
 * `KEY=VALUE` lines, as `bay apps env set` and a secret set take them:
 * comments and blanks skipped, a key twice refused, quotes stripped.
 */
export const parseAssignments = (text: string): Record<string, string> => {
  const values: Record<string, string> = {};
  let n = 0;
  for (const raw of text.split("\n")) {
    n++;
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 0)
      throw new Error(
        `line ${n} is not an assignment: ${JSON.stringify(line)}, expected KEY=VALUE`,
      );
    const key = line.slice(0, eq).trim();
    if (!ENV_KEY.test(key))
      throw new Error(
        `line ${n}: "${key}" is not a usable environment variable name`,
      );
    if (key in values) throw new Error(`line ${n}: ${key} is assigned twice`);
    let value = line.slice(eq + 1).trim();
    if (value.length > MAX_ENV_VALUE)
      throw new Error(`line ${n}: ${key} is over 1 MiB`);
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    )
      value = value.slice(1, -1);
    values[key] = value;
  }
  return values;
};

/** Refuse a Bay-owned key in what a person or Lore sets. */
export const refuseBayOwned = (values: Record<string, string>): void => {
  const owned = Object.keys(values).filter(isBayOwned).sort();
  if (owned.length) {
    throw new Error(
      `${owned.join(", ")} ${owned.length === 1 ? "is" : "are"} managed by Bay and cannot be set: Bay rewrites ${owned.length === 1 ? "it" : "them"} on every deploy`,
    );
  }
  for (const key of Object.keys(values)) {
    if (!ENV_KEY.test(key))
      throw new Error(`"${key}" is not a usable environment variable name`);
  }
};

/** An APP_SECRET Bay accepts: not empty, bounded, no space or control character. */
export const checkAppSecret = (value: string): void => {
  if (!value) throw new Error("the key is empty");
  if (Buffer.byteLength(value) > 4096)
    throw new Error("the key is more than 4096 bytes");
  for (const ch of value) {
    const code = ch.codePointAt(0)!;
    if (code < 0x21 || code === 0x7f)
      throw new Error("the key holds a space or a control character");
  }
};

/**
 * Whether a stack environment brings its own database: a DATABASE_URL in
 * its variables that is not SQLite (a Postgres service in the stack). Its
 * app services then run on it, whatever SQLite Bay provisioned for them.
 */
export const stackBringsDatabase = (root: string, project: string): boolean => {
  const url = loadEnvFile(join(root, "stacks", project, ".env")).DATABASE_URL;
  return Boolean(url && !url.startsWith("sqlite://"));
};
