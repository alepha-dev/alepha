import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { describe, expect, it } from "vitest";

describe("EmbeddedStaticFileSource", () => {
  /**
   * Built wrongly on purpose, in a Node process of its own, where `Bun` does
   * not exist whatever runs this spec. It must fail at boot with a reason, not
   * on the first request with `Bun is not defined`.
   */
  it("refuses to be built without the Bun runtime", () => {
    const index = pathToFileURL(join(import.meta.dirname, "../index.ts")).href;
    const output = execFileSync(
      "node",
      [
        "--input-type=module",
        "--eval",
        `
const { AlephaError } = await import("alepha");
const { EmbeddedStaticFileSource } = await import(${JSON.stringify(index)});
try {
  new EmbeddedStaticFileSource({ "/app.css": "/$bunfs/root/app.css" }, 1767323045000);
  console.log(JSON.stringify({ built: true }));
} catch (error) {
  console.log(JSON.stringify({ alepha: error instanceof AlephaError, message: error.message }));
}`,
      ],
      { encoding: "utf8" },
    );
    expect(JSON.parse(output)).toEqual({
      alepha: true,
      message: expect.stringMatching(/Bun binary they were compiled into/),
    });
  });
});
