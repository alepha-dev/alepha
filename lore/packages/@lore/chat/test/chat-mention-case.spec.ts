import { Alepha } from "alepha";
import { describe, it } from "vitest";

import { ChatMentionParser } from "../src/api/services/ChatMentionParser.ts";

/**
 * A bot is mentioned by its name in any case (#Q5857): `Lander` answers
 * `@lander`, `@Lander` and `@LanDer`, and a project bot named `Jarvis`
 * answers `@JARVIS` as well as `@jarvis`. The stored handle is the name's
 * lowercase, and that is what the parse answers.
 */
describe("ChatMentionParser", () => {
  const parse = (body: string, agents: string[]) =>
    Alepha.create().inject(ChatMentionParser).parse(body, [], agents);

  it("names a bot whatever the case of the mention", ({ expect }) => {
    for (const body of ["@lander go", "@Lander go", "@LanDer go"]) {
      expect(parse(body, ["lander"]).agents).toEqual(["lander"]);
    }
  });

  it("names a bot once, however it is written, and keeps the stored handle", ({
    expect,
  }) => {
    const parsed = parse("@Jarvis and @JARVIS, then @jarvis.", ["jarvis"]);
    expect(parsed.agents).toEqual(["jarvis"]);
  });

  it("matches an agent list given in any case", ({ expect }) => {
    expect(parse("@jarvis", ["Jarvis"]).agents).toEqual(["jarvis"]);
  });
});
