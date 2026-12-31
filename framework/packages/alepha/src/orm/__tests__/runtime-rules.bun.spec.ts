import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";

import {
  Alepha,
  RuntimeRulesProvider,
  RuntimeViolationRecorder,
  z,
} from "alepha";
import { $entity, $repository, db, ormRulesOptions } from "alepha/orm";

const notes = $entity({
  name: "runtime_rules_bun_notes",
  schema: z.object({
    id: db.primaryKey(z.integer()),
    title: z.text(),
  }),
});

class Notes {
  notes = $repository(notes);
}

/**
 * JavaScriptCore writes a call site its own way: `at <anonymous>` for the
 * first pass of a loop, `at async <anonymous>` for the next ones (#Q6739).
 */
describe("db.repeated-query on Bun", () => {
  it("blames a loop written directly in a unit's function, at its own line", async () => {
    const alepha = Alepha.create({ env: { DATABASE_URL: ":memory:" } });
    const violations = alepha.inject(RuntimeViolationRecorder);
    const rules = alepha.inject(RuntimeRulesProvider);
    rules.options.coldStart = false;
    alepha.store.mut(ormRulesOptions, (current) => ({
      ...current,
      "db.repeated-query": { ...current["db.repeated-query"], limit: 3 },
    }));
    const app = alepha.inject(Notes);
    await alepha.start();

    await rules.runUnit({ kind: "job", route: "nightly" }, async () => {
      for (let i = 0; i < 4; i++) {
        await app.notes.findMany({}); // the blamed line
      }
    });

    const violation = violations.expectOne("db.repeated-query");
    expect(violation.measured).toBe(4);
    const line =
      readFileSync(import.meta.path, "utf8")
        .split("\n")
        .findIndex((it) => it.endsWith("// the blamed line")) + 1;
    expect(violation.stack?.split("\n")[0]).toContain(
      `runtime-rules.bun.spec.ts:${line}:`,
    );
    await alepha.stop();
  });
});
