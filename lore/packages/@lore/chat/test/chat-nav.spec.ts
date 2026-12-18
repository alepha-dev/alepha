import { projectFixture } from "@lore/core/testing";
import { ProjectShellRegistry, type ProjectShellContext } from "@lore/core/web";
import { Alepha } from "alepha";
import { describe, it } from "vitest";

import { chatUnreadAtom } from "../src/web/app/atoms/chatUnreadAtom.ts";
import { ChatShell } from "../src/web/app/shell/ChatShell.ts";

/**
 * Chat's mode registration in the project shell (#E161, #Q5578): registered as
 * a sidebar mode rather than an Activity nav row, offered only when `chat` is
 * enabled and the reader holds `chat:read`.
 */
const boot = () => {
  const alepha = Alepha.create();
  alepha.inject(ChatShell);
  return { alepha, shell: alepha.inject(ProjectShellRegistry) };
};

const makeContext = (
  alepha: Alepha,
  routeName = "projectChat",
): ProjectShellContext => ({
  routeName,
  params: {},
  get: (atom) => alepha.store.get(atom),
});

const offeredModeKeys = (
  alepha: Alepha,
  shell: ProjectShellRegistry,
  capabilities: string[],
  permissions: string[],
): string[] =>
  shell
    .offeredModes(
      {
        ...projectFixture({ capabilities: capabilities as never }),
        permissions,
      } as never,
      makeContext(alepha),
    )
    .map((mode) => mode.key);

describe("the Chat sidebar mode (#Q5578)", () => {
  it("is offered with chat on and chat:read held, and only then", ({
    expect,
  }) => {
    const { alepha, shell } = boot();

    expect(offeredModeKeys(alepha, shell, ["chat"], ["chat:read"])).toContain(
      "chat",
    );
    expect(
      offeredModeKeys(alepha, shell, ["plan"], ["chat:read"]),
    ).not.toContain("chat");
    expect(offeredModeKeys(alepha, shell, ["chat"], [])).not.toContain("chat");
    expect(shell.navOf("chat")).toEqual([]);
  });

  it("activates on projectChat routes and surfaces unread and mention counts", ({
    expect,
  }) => {
    const { alepha, shell } = boot();

    expect(shell.modeFor("projectChat").key).toBe("chat");
    expect(shell.modeFor("projectChatRoom").key).toBe("chat");
    expect(shell.modeFor("projectDashboard").key).toBe("project");

    const mode = shell.modeFor("projectChat");
    expect(shell.reads()).toContain(chatUnreadAtom);
    expect(mode.sidebar).toBeDefined();

    alepha.store.set(chatUnreadAtom, { projectId: 1, total: 0, mentions: 0 });
    expect(mode.count?.(makeContext(alepha))).toBeUndefined();

    alepha.store.set(chatUnreadAtom, { projectId: 1, total: 4, mentions: 0 });
    expect(mode.count?.(makeContext(alepha))).toBe(4);

    alepha.store.set(chatUnreadAtom, { projectId: 1, total: 4, mentions: 2 });
    expect(mode.count?.(makeContext(alepha))).toBe("@4");
  });
});
