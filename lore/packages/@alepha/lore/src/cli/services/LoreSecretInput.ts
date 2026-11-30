import { $inject, AlephaError } from "alepha";
import { ConsoleInputProvider } from "alepha/command";

/**
 * Reads a secret a member types or pipes, and never shows it (#Q4638): an
 * agent account's token or API key. It never comes from an argument, which
 * `ps` and a shell history would keep, and it is never printed back.
 *
 * - **Piped** (`< key.txt`, `pass show | lore ...`): stdin, read to its end.
 * - **At a terminal**: the controlling terminal itself (`/dev/tty`), raw and
 *   without echo, so not even the characters typed appear, and nothing the
 *   process's stdout or stderr carries holds it.
 *
 * Neither: refused, saying where to run it. That is the case of an agent's
 * shell (Claude Code's Bash tool has no terminal): the member types the token
 * in a terminal of their own, and the agent never sees it.
 */
export class LoreSecretInput {
  protected readonly input = $inject(ConsoleInputProvider);

  public async read(prompt: string): Promise<string> {
    const value = this.input.isTTY()
      ? await this.readTerminal(prompt)
      : (await this.input.readAll()).trim();
    if (!value) {
      throw new AlephaError(
        "No secret was given: nothing on stdin, nothing typed",
      );
    }
    return value;
  }

  /**
   * One line from the controlling terminal, raw, no echo: Enter ends it,
   * Backspace erases, Ctrl-C and Ctrl-D give up.
   */
  protected async readTerminal(prompt: string): Promise<string> {
    const fs = await import("node:fs");
    const tty = await import("node:tty");
    let fd: number;
    try {
      fd = fs.openSync("/dev/tty", "r+");
    } catch {
      throw new AlephaError(
        "No terminal to read the secret from: run this command in a terminal of your own, or pipe the secret on stdin",
      );
    }
    const stream = new tty.ReadStream(fd);
    const out = new tty.WriteStream(fd);
    out.write(prompt);
    stream.setRawMode(true);
    try {
      return await new Promise<string>((resolve, reject) => {
        let value = "";
        stream.on("data", (chunk: Buffer) => {
          for (const char of chunk.toString("utf8")) {
            if (char === "\r" || char === "\n") {
              resolve(value.trim());
              return;
            }
            if (char === "\u0003" || char === "\u0004") {
              reject(new AlephaError("Cancelled"));
              return;
            }
            if (char === "\u007f" || char === "\b") {
              value = value.slice(0, -1);
              continue;
            }
            value += char;
          }
        });
        stream.on("error", reject);
      });
    } finally {
      stream.setRawMode(false);
      out.write("\n");
      stream.destroy();
      out.destroy();
    }
  }
}
