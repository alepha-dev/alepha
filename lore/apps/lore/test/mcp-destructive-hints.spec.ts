import { ChatToolPolicy } from "@lore/core/schemas";
import { Alepha } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { McpServerProvider } from "alepha/mcp";
import { AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { describe, it } from "vitest";

import { bootLore } from "./fixtures/bootLore.ts";

/**
 * Every MCP tool that deletes, removes or revokes declares
 * `destructiveHint: true` (#Q5896): it is what holds a chat bot's call on
 * the member's confirmation card, and a chat has no other guard than the
 * member's rank.
 *
 * A tool is read as one by its name or by what its description says it
 * does. One that only sounds like it goes in {@link NOT_A_REMOVAL}, with
 * its reason.
 */
const NAME =
  /_(delete|remove|revoke|unlend|disconnect|rotate|reset|purge|drop|clear|wipe|destroy|merge|enrol|detach)$/;

/**
 * A description's opening sentence, where a tool says what it does.
 */
const OPENING = /^(⚠️ )?(delete|remove|revoke|drop|purge|wipe|erase)s?\b/i;

const NOT_A_REMOVAL: Record<string, string> = {
  release_detach:
    "Takes work out of a release and deletes nothing: release_attach puts it back.",
};

describe("MCP destructive hints (#Q5896)", () => {
  const tools = () => {
    const alepha = Alepha.create({
      env: { LOG_LEVEL: "error", DATABASE_URL: ":memory:" },
    });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    bootLore(alepha, ["api", "mcp"]);
    return alepha.inject(McpServerProvider).getTools();
  };

  it("declares every tool that deletes, removes or revokes", ({ expect }) => {
    const removing = tools().filter(
      (tool) =>
        NAME.test(tool.name) || OPENING.test(tool.options.description ?? ""),
    );
    // Over an empty list the assertion below proves nothing.
    expect(removing.length).toBeGreaterThan(25);

    expect(
      removing
        .filter((tool) => !(tool.name in NOT_A_REMOVAL))
        .filter((tool) => tool.options.annotations?.destructiveHint !== true)
        .map((tool) => tool.name),
    ).toEqual([]);
  });

  it("keeps no exception that is gone or that declares the hint", ({
    expect,
  }) => {
    const all = tools();
    for (const [name, reason] of Object.entries(NOT_A_REMOVAL)) {
      const tool = all.find((it) => it.name === name);
      expect(tool, name).toBeDefined();
      expect(tool?.options.annotations?.destructiveHint, name).not.toBe(true);
      expect(reason.length).toBeGreaterThan(20);
    }
    for (const name of Object.keys(ChatToolPolicy.REMOVING_VERBS)) {
      expect(
        all.some((it) => it.name === name),
        name,
      ).toBe(true);
    }
  });
});
