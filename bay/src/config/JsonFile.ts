import { readFile } from "node:fs/promises";

import { AlephaError } from "alepha";

import { AtomicFileWriter } from "../core/AtomicFileWriter.ts";

/**
 * A JSON file written the only safe way: to a temporary file beside it,
 * flushed, then renamed over it. A crash leaves the old file or the new one,
 * never half of either. Mode `0600` from creation, so no window exists in
 * which a token is world-readable; its folder is created `0700`.
 */
export class JsonFile {
  public static async read(path: string): Promise<unknown> {
    let text: string;
    try {
      text = await readFile(path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return undefined;
      }
      throw error;
    }
    if (text.trim() === "") {
      return undefined;
    }
    try {
      return JSON.parse(text);
    } catch (error) {
      throw new AlephaError(
        `${path} is not valid JSON: ${(error as Error).message}`,
      );
    }
  }

  public static async write(path: string, value: unknown): Promise<void> {
    await AtomicFileWriter.writeJson(path, value, { pretty: true });
  }
}
