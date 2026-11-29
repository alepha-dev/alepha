import { describe, it } from "vitest";

import { readPromptOn, writePromptOn } from "./promptOn.ts";

/**
 * The trigger form's controls read and write the one `on` word (#Q4581):
 * every word the server writes comes back unchanged, and one the controls
 * cannot express opens as text.
 */
describe("promptOn", () => {
  it("reads every word the server writes and writes it back unchanged", ({
    expect,
  }) => {
    for (const on of [
      "manual",
      "hourly",
      "6h",
      "daily@0",
      "daily@23",
      "weekly@mon@7",
      "weekly@sun@0",
      "event:quest.created",
      "event:quest.created,feedback.created",
      "event:quest.created,daily@7",
      "event:error.created,error.reopened,weekly@fri@18",
    ]) {
      const fields = readPromptOn(on);
      expect(fields.when).not.toBe("text");
      expect(writePromptOn(fields)).toBe(on);
    }
  });

  it("tells by hand, events, a schedule and both apart", ({ expect }) => {
    expect(readPromptOn("manual").when).toBe("manual");
    expect(readPromptOn("").when).toBe("manual");
    expect(readPromptOn("event:quest.created").when).toBe("events");
    expect(readPromptOn("daily@7")).toMatchObject({
      when: "schedule",
      schedule: "daily",
      hour: "7",
    });
    expect(readPromptOn("weekly@tue@9")).toMatchObject({
      when: "schedule",
      schedule: "weekly",
      weekday: "tue",
      hour: "9",
    });
    expect(readPromptOn("event:a,b,hourly")).toMatchObject({
      when: "both",
      events: ["a", "b"],
      schedule: "hourly",
    });
  });

  it("opens a word the controls cannot express as text, kept as written", ({
    expect,
  }) => {
    for (const on of [
      "daily@7,hourly",
      "daily@24",
      "weekly@xyz@7",
      "sometimes",
    ]) {
      const fields = readPromptOn(on);
      expect(fields.when).toBe("text");
      expect(fields.raw).toBe(on);
      expect(writePromptOn(fields)).toBe(on);
    }
  });

  it("writes only the part the choice keeps", ({ expect }) => {
    const fields = readPromptOn("event:quest.created,daily@7");
    expect(writePromptOn({ ...fields, when: "events" })).toBe(
      "event:quest.created",
    );
    expect(writePromptOn({ ...fields, when: "schedule" })).toBe("daily@7");
    expect(writePromptOn({ ...fields, when: "manual" })).toBe("manual");
    expect(
      writePromptOn({ ...fields, when: "schedule", schedule: "weekly" }),
    ).toBe("weekly@mon@7");
  });
});
