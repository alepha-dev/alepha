import { Alepha } from "alepha";
import { BadRequestError } from "alepha/server";
import { describe, it } from "vitest";

import { ContentFilter } from "../src/api/services/ContentFilter.ts";

/**
 * The words an instance refuses (#Q6165): whole words, whatever their case
 * and accents, from the list the admin writes.
 */
describe("ContentFilter", () => {
  const boot = async (blockedWords?: string[]) => {
    const alepha = Alepha.create({
      env: { LOG_LEVEL: "error", DATABASE_URL: ":memory:" },
    });
    const filter = alepha.inject(ContentFilter);
    await alepha.start();
    if (blockedWords) await filter.moderation.set({ blockedWords });
    return filter;
  };

  it("refuses nothing while the list is empty", async ({ expect }) => {
    const filter = await boot();
    expect(await filter.find("anything at all")).toBeUndefined();
  });

  it("matches a word whatever its case, accents and punctuation", async ({
    expect,
  }) => {
    const filter = await boot(["Crétin", "go away"]);
    expect(await filter.find("quel CRETIN!")).toBe("Crétin");
    expect(await filter.find("*crétin*")).toBe("Crétin");
    expect(await filter.find("just go\n  away")).toBe("go away");
    // An invisible character inside the word does not hide it.
    expect(await filter.find("cré\u200btin")).toBe("Crétin");
  });

  it("lets a longer word holding it through", async ({ expect }) => {
    const filter = await boot(["ass"]);
    expect(await filter.find("a classic assembly")).toBeUndefined();
    expect(await filter.find("an ass.")).toBe("ass");
  });

  it("ignores an entry with no word in it", async ({ expect }) => {
    const filter = await boot(["", "  ", "!!"]);
    expect(await filter.find("hello !! there")).toBeUndefined();
  });

  it("matches an entry with symbols as it is written, never as its letters alone", async ({
    expect,
  }) => {
    const filter = await boot(["a$$", "C++", "@ss"]);
    expect(await filter.find("a cat and a dog")).toBeUndefined();
    expect(await filter.find("c is a letter, ss too")).toBeUndefined();
    expect(await filter.find("what an A$$!")).toBe("a$$");
    expect(await filter.find("I write c++.")).toBe("C++");
    expect(await filter.find("mail me at bo@ssh.example")).toBeUndefined();
  });

  it("names the word it refuses", async ({ expect }) => {
    const filter = await boot(["spam"]);
    await expect(filter.assertAllowed("some spam here")).rejects.toThrow(
      new BadRequestError(
        'The word "spam" is not allowed here. Remove it and send again.',
      ),
    );
  });
});
