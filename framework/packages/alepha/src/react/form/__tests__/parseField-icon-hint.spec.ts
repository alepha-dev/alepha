import { Alepha, z } from "alepha";
import { AlephaLogger } from "alepha/logger";
import { describe, it } from "vitest";

import { parseField } from "../helpers/parseField.ts";
import { FormModel } from "../services/FormModel.ts";

/**
 * The hint is guessed from the field's own name. It used to read the whole
 * dotted path, so every field under `passwordPolicy` was a password, and a
 * string there was masked (#Q6239).
 */
describe("parseField icon hint", () => {
  const field = async (parent: string, name: string) => {
    const alepha = Alepha.create().with(AlephaLogger);
    await alepha.start();
    const form = alepha.inject(FormModel, {
      lifetime: "transient",
      args: [
        "f1",
        {
          id: "f1",
          schema: z.object({
            passwordPolicy: z.object({
              minLength: z.integer(),
              pattern: z.string(),
            }),
            account: z.object({ password: z.string(), email: z.string() }),
          }),
          handler: () => {},
        },
      ],
    }) as FormModel<any>;
    return parseField(form.input[parent].items[name]);
  };

  it("ignores the name of the object around the field", async ({ expect }) => {
    expect((await field("passwordPolicy", "minLength")).iconHint).toBe(
      "number",
    );
    expect((await field("passwordPolicy", "pattern")).iconHint).toBe("text");
  });

  it("still reads a nested field's own name", async ({ expect }) => {
    expect((await field("account", "password")).iconHint).toBe("password");
    expect((await field("account", "email")).iconHint).toBe("email");
  });
});
