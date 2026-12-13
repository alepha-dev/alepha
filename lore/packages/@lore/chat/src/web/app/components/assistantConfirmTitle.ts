/**
 * The title of a write's confirmation card, read from the call (#Q4631, #Q4896):
 * "Deletes epic 3", "Deploys app web to production (build 1.4.0)", "Runs
 * workflow 12 on main". One rule for every tool, so a new `$tool` gets a
 * sentence without a card of its own: the verb is the tool name's last
 * word, the thing the rest of it, the target the first identifying field
 * of the input, and where it lands the environment or the ref it names.
 *
 * Answers the dictionary keys and their arguments, for the card to
 * translate; `undefined` when the verb is not one the card knows, and the
 * card then asks "Run <tool>?".
 */
export interface ConfirmTitle {
  verb: ConfirmVerb;
  /**
   * What the call acts on: a noun both dictionaries name
   * (`assistant.confirm.noun.<key>`), else the tool's own words.
   */
  noun: { key: ConfirmNoun } | { words: string };
  target?: string;
  clauses: Array<{ key: ConfirmClause; arg: string }>;
}

export type ConfirmVerb =
  | "delete"
  | "remove"
  | "publish"
  | "run"
  | "rerun"
  | "cancel"
  | "deploy"
  | "rollback"
  | "rollbackTo"
  | "set"
  | "revoke"
  | "land";

export type ConfirmClause =
  | "to"
  | "in"
  | "on"
  | "build"
  | "atRevision"
  | "toRevision"
  | "ofStack"
  | "ofFolio"
  | "onHost";

/**
 * The nouns the waiting tools act on, each named in both dictionaries: a
 * French title takes its article and its word, never the tool's English.
 */
const NOUNS = [
  "quest",
  "folio",
  "epic",
  "release",
  "area",
  "directory",
  "folio_attachment",
  "rows",
  "folio_columns",
  "dashboard_card",
  "monitor",
  "requirement",
  "usecase",
  "prompt",
  "app",
  "stack",
  "deploy",
  "workflow",
  "workflow_run",
  "agent_account",
  "pull_request",
] as const;

export type ConfirmNoun = (typeof NOUNS)[number];

const KNOWN_NOUNS = new Set<string>(NOUNS);

const VERBS = new Set<string>([
  "delete",
  "remove",
  "publish",
  "run",
  "rerun",
  "cancel",
  "deploy",
  "rollback",
  "set",
  "revoke",
  "land",
]);

/**
 * Tools whose name does not read as `<thing>_<verb>`, or whose target is
 * not the first identifying field.
 */
const SHAPES: Record<
  string,
  { verb?: ConfirmVerb; noun?: ConfirmNoun; target?: string }
> = {
  deploy_start: { verb: "deploy", noun: "app" },
  deploy_rollback: { verb: "rollbackTo", noun: "deploy" },
  workflow_rerun: { noun: "workflow_run" },
  workflow_cancel: { noun: "workflow_run" },
  job_pull_request_land: { noun: "pull_request" },
  folio_row_delete: { noun: "rows", target: "rows" },
  folio_column_set: { noun: "folio_columns" },
};

/**
 * The fields that name what a call acts on, first match wins: a stack
 * before an app, either before the build it ships, a per-project number
 * before an id.
 */
const TARGETS = [
  "stack",
  "app",
  "shortId",
  "number",
  "directory_shortId",
  "attachment_shortId",
  "tag",
  "name",
  "card",
  "workflow_id",
  "run_id",
  "deployment",
  "monitor_id",
  "id",
];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-/i;

/**
 * A field's value as a few words: a UUID cut to its first block, a list
 * joined.
 */
const word = (value: unknown): string | undefined => {
  if (value === undefined || value === null || value === "") return undefined;
  if (Array.isArray(value)) {
    const items = value.map(word).filter(Boolean);
    return items.length ? items.join(", ") : undefined;
  }
  if (typeof value === "string") {
    return UUID.test(value) ? value.slice(0, 8) : value;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return undefined;
};

/**
 * A tool name's words: `dashboard_card` reads "dashboard card".
 */
const readable = (name: string): string =>
  name
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .toLowerCase()
    .trim();

export const assistantConfirmTitle = (
  tool: string,
  input: Record<string, unknown>,
): ConfirmTitle | undefined => {
  const shape = SHAPES[tool] ?? {};
  const cut = tool.lastIndexOf("_");
  const last = cut === -1 ? tool : tool.slice(cut + 1);
  const verb =
    shape.verb ?? (VERBS.has(last) ? (last as ConfirmVerb) : undefined);
  if (!verb) return undefined;

  // One app of a stack, shipped alone (`stack_deploy` with `app`): the
  // title names the app, then its stack.
  const oneApp = tool === "stack_deploy" && word(input.app) !== undefined;
  const slug =
    shape.noun ?? (oneApp ? "app" : cut === -1 ? "" : tool.slice(0, cut));
  const noun: ConfirmTitle["noun"] = KNOWN_NOUNS.has(slug)
    ? { key: slug as ConfirmNoun }
    : { words: readable(slug) };

  const keys = shape.target ? [shape.target] : oneApp ? ["app"] : TARGETS;
  let target: string | undefined;
  for (const key of keys) {
    target = word(input[key]);
    if (target !== undefined) break;
  }

  const clauses: ConfirmTitle["clauses"] = [];
  const stack = word(input.stack);
  if (oneApp && stack) clauses.push({ key: "ofStack", arg: stack });
  // The folio whose rows go: the rows are the target.
  const folio = word(input.shortId) ?? word(input.id);
  if (tool === "folio_row_delete" && folio) {
    clauses.push({ key: "ofFolio", arg: folio });
  }
  const env = word(input.env);
  if (env) clauses.push({ key: verb === "deploy" ? "to" : "in", arg: env });
  const ref = word(input.ref);
  if (ref) clauses.push({ key: "on", arg: ref });
  // The build an app ships: a stack's `tag` goes with its `app` only. None
  // named is `latest`, the one tag whose bytes may be replaced, so the
  // card says so rather than staying silent.
  if (verb === "deploy" && word(input.app) !== undefined) {
    clauses.push({ key: "build", arg: word(input.tag) ?? "latest" });
  }
  const revision = word(input.revision);
  if (revision && !oneApp) {
    clauses.push({
      key: verb === "rollback" ? "toRevision" : "atRevision",
      arg: revision,
    });
  }
  const host = word(input.host);
  if (tool === "prompt_run" && host) clauses.push({ key: "onHost", arg: host });
  return { verb, noun, target, clauses };
};
