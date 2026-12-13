import { randomBytes } from "node:crypto";
import { chmod, mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";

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
      throw new Error(`${path} is not valid JSON: ${(error as Error).message}`);
    }
  }

  public static async write(path: string, value: unknown): Promise<void> {
    const folder = dirname(path);
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const temp = join(folder, `.${randomBytes(6).toString("hex")}.tmp`);
    const handle = await open(temp, "wx", 0o600);
    try {
      await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`);
      await handle.sync();
    } catch (error) {
      await handle.close();
      await rm(temp, { force: true });
      throw error;
    }
    await handle.close();
    // `open` honours the umask, which can only remove bits: set it anyway,
    // in case a umask of 0 met a mode that was not 0600.
    await chmod(temp, 0o600);
    await rename(temp, path);
  }
}
