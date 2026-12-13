/**
 * The title of a delete's confirmation card, read from the call (#Q4631,
 * #Q4896): "Deletes epic 3", "Deletes rows 3, 4 of folio 5". Only a tool
 * declaring `destructiveHint` waits on a card (#Q5093). One rule for every
 * tool, so a new `$tool` gets a sentence without a card of its own: the verb
 * is the tool name's last word, the thing the rest of it, the target the
 * first identifying field of the input.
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

export type ConfirmVerb = "delete" | "remove" | "set" | "revoke";

export type ConfirmClause = "ofFolio";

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
  "agent_account",
] as const;

export type ConfirmNoun = (typeof NOUNS)[number];

const KNOWN_NOUNS = new Set<string>(NOUNS);

const VERBS = new Set<string>(["delete", "remove", "set", "revoke"]);

/**
 * Tools whose name does not read as `<thing>_<verb>`, or whose target is
 * not the first identifying field.
 */
const SHAPES: Record<
  string,
  { verb?: ConfirmVerb; noun?: ConfirmNoun; target?: string }
> = {
  folio_row_delete: { noun: "rows", target: "rows" },
  folio_column_set: { noun: "folio_columns" },
};

/**
 * The fields that name what a call acts on, first match wins: a per-project
 * number before an id.
 */
const TARGETS = [
  "shortId",
  "number",
  "directory_shortId",
  "attachment_shortId",
  "tag",
  "name",
  "card",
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

  const slug = shape.noun ?? (cut === -1 ? "" : tool.slice(0, cut));
  const noun: ConfirmTitle["noun"] = KNOWN_NOUNS.has(slug)
    ? { key: slug as ConfirmNoun }
    : { words: readable(slug) };

  const keys = shape.target ? [shape.target] : TARGETS;
  let target: string | undefined;
  for (const key of keys) {
    target = word(input[key]);
    if (target !== undefined) break;
  }

  const clauses: ConfirmTitle["clauses"] = [];
  // The folio whose rows go: the rows are the target.
  const folio = word(input.shortId) ?? word(input.id);
  if (tool === "folio_row_delete" && folio) {
    clauses.push({ key: "ofFolio", arg: folio });
  }
  return { verb, noun, target, clauses };
};
