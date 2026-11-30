import type { Alepha } from "alepha";
import { McpServerProvider, type ToolPrimitive } from "alepha/mcp";
import type { ActionPrimitive } from "alepha/server";

/**
 * The gates each MCP tool runs (#Q4631), read off the code: what
 * `assistantToolGates.ts` must hold.
 *
 * A Lore `$tool` gates nothing itself: its handler calls controller
 * `$action`s, whose `$ownsProject({ requires })` is the gate. This reads the
 * handler's source for `this.<field>.<action>` and follows a helper it calls
 * (`this.<method>(`, `this.<tools>.<method>(`) two levels down, then reads
 * each action's permissions from its middlewares, as the client's action
 * registry does.
 *
 * A read tool keeps every gate it runs: it needs them all. A write tool
 * keeps its non-GET gates when it has one: a write runs the read gates of
 * what it resolves too, and those say nothing about who may write.
 */
export const deriveToolGates = (alepha: Alepha): Record<string, string[][]> => {
  const out: Record<string, string[][]> = {};
  const tools = alepha.inject(McpServerProvider).getTools() as Array<
    ToolPrimitive<any> & {
      config: { service: new (...args: any[]) => unknown };
    }
  >;
  for (const tool of [...tools].sort((a, b) => a.name.localeCompare(b.name))) {
    const instance = alepha.inject(tool.config.service) as Record<string, any>;
    const actions = new Map<string, ActionPrimitive<any>>();
    const seen = new Set<string>();
    const scan = (
      owner: Record<string, any>,
      source: string,
      depth: number,
    ) => {
      for (const match of source.matchAll(/this\.(\w+)\.(\w+)/g)) {
        const [, field, member] = match;
        const target = owner[field]?.[member];
        const key = `${field}.${member}`;
        if (seen.has(key)) continue;
        seen.add(key);
        if (target && Array.isArray(target.middlewares)) {
          actions.set(key, target);
        } else if (typeof target === "function" && depth < 2) {
          scan(owner[field], target.toString(), depth + 1);
        }
      }
      for (const match of source.matchAll(/this\.(\w+)\(/g)) {
        const key = `this.${match[1]}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const method = owner[match[1]];
        if (typeof method === "function" && depth < 2) {
          scan(owner, method.toString(), depth + 1);
        }
      }
    };
    scan(instance, tool.options.handler.toString(), 0);

    const readOnly = tool.options.annotations?.readOnlyHint === true;
    const all = [...actions.values()];
    const writes = all.filter((action) => action.method !== "GET");
    const kept = !readOnly && writes.length > 0 ? writes : all;
    const gates = new Map<string, string[]>();
    for (const action of kept) {
      const permissions = permissionsOf(action);
      if (permissions.length > 0) {
        gates.set(permissions.join("+"), permissions);
      }
    }
    out[tool.name] = [...gates.values()].sort((a, b) =>
      a.join("+").localeCompare(b.join("+")),
    );
  }
  return out;
};

/**
 * The permissions an action's own middlewares require, sorted.
 */
export const permissionsOf = (action: ActionPrimitive<any>): string[] =>
  [
    ...new Set(
      action.middlewares
        .flatMap((mw: any) => String(mw?.meta?.permissions ?? "").split(","))
        .map((it) => it.trim())
        .filter(Boolean),
    ),
  ].sort();
