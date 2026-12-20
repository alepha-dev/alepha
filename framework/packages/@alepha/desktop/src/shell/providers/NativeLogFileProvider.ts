import { rename } from "node:fs/promises";

import { LogFileProvider } from "./LogFileProvider.ts";

/**
 * {@link LogFileProvider} with `dup2` and POSIX `rename`.
 */
export class NativeLogFileProvider extends LogFileProvider {
  public async redirect(file: string): Promise<void> {
    const { Descriptors } = await import("../native/Descriptors.ts");
    const descriptors = await new Descriptors().init();
    descriptors.redirectOutput(file);
  }

  public async rename(from: string, to: string): Promise<void> {
    await rename(from, to);
  }
}
