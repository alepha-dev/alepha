import { Alepha } from "alepha";
import { describe, it } from "vitest";

import { FeedbackPageName } from "../src/api/services/FeedbackPageName.ts";

/**
 * The page a feedback counts under (#Q5976).
 */
describe("FeedbackPageName", () => {
  const names = Alepha.create({
    env: { PUBLIC_URL: "https://lore.example" },
  }).inject(FeedbackPageName);
  const of = (hostUrl: string, hostPath: string) =>
    names.of({ hostUrl, hostPath, userAgent: "" });

  it("adds up the pages of one kind on another app", ({ expect }) => {
    const url = "https://app.example/x";

    expect(of(url, "/orders/1234/edit")).toBe("orders/:id");
    expect(of(url, "/orders/77?tab=a#b")).toBe("orders/:id");
    expect(of(url, "/u/0f8fad5b-d9cb-469f-a165-70867728950e")).toBe("u/:id");
    expect(of(url, "/")).toBe("/");
  });

  it("drops the project's slug on this instance", ({ expect }) => {
    const url = "https://lore.example/acme/quests/12";

    expect(of(url, "/acme/quests/12")).toBe("quests");
    expect(of(url, "/acme/settings/work")).toBe("settings/work");
    expect(of(url, "/acme/settings/work/board")).toBe("settings/work/board");
    expect(of(url, "/acme/settings/work/feedback#errors")).toBe(
      "settings/work/feedback",
    );
    expect(of(url, "/acme/settings/areas/12")).toBe("settings/areas");
    expect(of(url, "/acme/settings")).toBe("settings");
    expect(of(url, "/acme")).toBe(":project");
    expect(of(url, "/")).toBe("/");
  });

  it("caps what it is given, and answers nothing for no page", ({ expect }) => {
    expect(of("not a url", `/${"z".repeat(1500)}`)).toHaveLength(100);
    expect(names.of(undefined)).toBe("");
  });
});
