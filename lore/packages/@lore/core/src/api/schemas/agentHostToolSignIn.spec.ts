import { describe, expect, it } from "vitest";

import { agentHostToolSignIn } from "./agentHostToolSignIn.ts";

describe("agentHostToolSignIn (#Q5267)", () => {
  const account = { name: "team-claude", agent: "claude", isDefault: true };

  it("names the project's account for a signed-out Claude or Copilot", () => {
    expect(
      agentHostToolSignIn({ name: "claude", signedIn: false }, [account]),
    ).toEqual({ signIn: "account", projectAccount: "team-claude" });
    expect(
      agentHostToolSignIn({ name: "copilot", signedIn: false }, [
        { name: "old", agent: "copilot", revokedAt: "2026-12-01" },
        { name: "pilot", agent: "copilot" },
      ]),
    ).toEqual({ signIn: "account", projectAccount: "pilot" });
  });

  it("reads the project's host-signed-in default as the host's, account or not", () => {
    expect(
      agentHostToolSignIn(
        { name: "claude", signedIn: false },
        [account],
        "claude",
      ),
    ).toEqual({ signIn: "needed" });
    expect(
      agentHostToolSignIn(
        { name: "claude", signedIn: true },
        [account],
        "claude",
      ),
    ).toEqual({ signIn: "host" });
  });

  it("asks for a host sign-in only when nothing else signs the tool in", () => {
    expect(
      agentHostToolSignIn({ name: "copilot", signedIn: false }, [account]),
    ).toEqual({ signIn: "needed" });
    expect(
      agentHostToolSignIn({ name: "antigravity", signedIn: false }, [
        { name: "agy", agent: "antigravity" },
      ]),
    ).toEqual({ signIn: "needed" });
    expect(agentHostToolSignIn({ name: "cf", signedIn: false }, [])).toEqual({
      signIn: "needed",
    });
  });

  it("says gh gets a token per job, a host sign-in is host, and lore nothing", () => {
    expect(agentHostToolSignIn({ name: "gh", signedIn: false }, [])).toEqual({
      signIn: "token",
    });
    expect(
      agentHostToolSignIn({ name: "antigravity", signedIn: true }, []),
    ).toEqual({ signIn: "host" });
    expect(agentHostToolSignIn({ name: "lore", signedIn: false }, [])).toEqual(
      {},
    );
    expect(agentHostToolSignIn({ name: "git" }, [])).toEqual({});
  });
});
