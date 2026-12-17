import { AlephaError } from "alepha";
/**
 * Colon paths: `apps:proxy:port` names `config.apps.proxy.port`. The colon,
 * not a dot, because a key may hold a dot (a domain, a unit name).
 */
export type JsonObject = Record<string, unknown>;

export function splitPath(path: string): string[] {
  const parts = path.split(":");
  if (parts.some((it) => it === "")) {
    throw new AlephaError(`"${path}" is not a key: use a:b:c`);
  }
  return parts;
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function getPath(root: unknown, path: string): unknown {
  let node: unknown = root;
  for (const part of splitPath(path)) {
    if (!isObject(node)) {
      return undefined;
    }
    node = node[part];
  }
  return node;
}

/** A copy of `root` with `path` set to `value`, creating objects on the way. */
export function setPath(
  root: JsonObject,
  path: string,
  value: unknown,
): JsonObject {
  const parts = splitPath(path);
  const copy = structuredClone(root);
  let node: JsonObject = copy;
  for (const part of parts.slice(0, -1)) {
    const next = node[part];
    if (next === undefined) {
      node[part] = {};
    } else if (!isObject(next)) {
      throw new AlephaError(`"${path}": ${part} holds a value, not a section`);
    }
    node = node[part] as JsonObject;
  }
  node[parts.at(-1) as string] = value;
  return copy;
}

/**
 * A copy of `root` without `path`, and without any section left empty by
 * removing it. Removing a key that is not there is not an error.
 */
export function deletePath(root: JsonObject, path: string): JsonObject {
  const parts = splitPath(path);
  const copy = structuredClone(root);
  const trail: JsonObject[] = [copy];
  let node: JsonObject = copy;
  for (const part of parts.slice(0, -1)) {
    const next = node[part];
    if (!isObject(next)) {
      return copy;
    }
    node = next;
    trail.push(node);
  }
  delete node[parts.at(-1) as string];
  for (let i = trail.length - 1; i > 0; i--) {
    if (Object.keys(trail[i] as JsonObject).length === 0) {
      delete (trail[i - 1] as JsonObject)[parts[i - 1] as string];
    }
  }
  return copy;
}

/**
 * What `bay set key value` means by `value`: JSON when it parses as JSON
 * (`true`, `8080`, `null`, `["a"]`), a plain string otherwise
 * (`https://lore.alepha.app`, `docker.service`).
 */
export function parseValue(text: string): unknown {
  const trimmed = text.trim();
  if (trimmed === "") {
    return "";
  }
  try {
    return JSON.parse(trimmed);
  } catch {
    return text;
  }
}
