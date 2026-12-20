import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Alepha, AlephaError } from "alepha";
import { MemoryFileSystemProvider } from "alepha/system";
import { describe, it } from "vitest";

import {
  AlephaDesktopShell,
  DesktopLogRotator,
  DesktopLogs,
  LogFileProvider,
  MemoryLogFileProvider,
  NativeLogFileProvider,
} from "../index.ts";

const file = "/Users/a/Library/Logs/dev.alepha.x/app.log";

const setup = () => {
  const alepha = Alepha.create({ env: { LOG_LEVEL: "silent" } }).with(
    AlephaDesktopShell,
  );
  const logs = alepha.inject(DesktopLogs);
  logs.maxBytes = 10;
  return {
    logs,
    fs: alepha.inject(MemoryFileSystemProvider),
    files: alepha.inject(LogFileProvider) as MemoryLogFileProvider,
  };
};

describe("DesktopLogs", () => {
  it("defaults to rotating at 10 MiB", ({ expect }) => {
    const alepha = Alepha.create().with(AlephaDesktopShell);
    expect(alepha.inject(DesktopLogs).maxBytes).toBe(10 * 1024 * 1024);
  });

  it("redirects output to the file, leaving a small file in place", async ({
    expect,
  }) => {
    const { logs, fs, files } = setup();
    await fs.writeFile(file, "short");

    expect(await logs.open(file)).toBe(true);

    expect(files.redirects).toEqual([file]);
    expect(fs.getFileContent(file)).toBe("short");
    expect(fs.files.has(`${file}.1`)).toBe(false);
  });

  it("rotates a full file atomically via rename into the one backup, replacing the previous backup", async ({
    expect,
  }) => {
    const { logs, fs, files } = setup();
    await fs.writeFile(`${file}.1`, "oldest");
    await fs.writeFile(file, "0123456789-full");

    await logs.rotate(file);

    expect(files.renames).toEqual([{ from: file, to: `${file}.1` }]);
    expect(fs.rmCalls).toEqual([]);
    expect(fs.getFileContent(`${file}.1`)).toBe("0123456789-full");
    expect(fs.files.has(file)).toBe(false);
    expect(files.redirects).toEqual([file]);
  });

  it("falls back to copy-and-remove only when rename fails with EXDEV", async ({
    expect,
  }) => {
    const { logs, fs, files } = setup();
    await fs.writeFile(`${file}.1`, "oldest");
    await fs.writeFile(file, "0123456789-exdev");
    files.renameFailure = Object.assign(new AlephaError("cross-device link"), {
      code: "EXDEV",
    });

    await logs.rotate(file);

    expect(fs.getFileContent(`${file}.1`)).toBe("0123456789-exdev");
    expect(fs.files.has(file)).toBe(false);
    expect(files.redirects).toEqual([file]);
  });

  it("does not fall back to copy-and-remove when rename fails with a non-EXDEV error", async ({
    expect,
  }) => {
    const { logs, fs, files } = setup();
    await fs.writeFile(file, "0123456789-perm");
    files.renameFailure = Object.assign(new AlephaError("permission denied"), {
      code: "EACCES",
    });
    const original = console.error;
    console.error = () => {};
    try {
      await logs.rotate(file);
    } finally {
      console.error = original;
    }

    expect(fs.getFileContent(file)).toBe("0123456789-perm");
    expect(fs.files.has(`${file}.1`)).toBe(false);
    expect(files.redirects).toEqual([]);
  });

  it("replaces the backup atomically on the real filesystem via NativeLogFileProvider.rename", async ({
    expect,
  }) => {
    const dir = await mkdtemp(join(tmpdir(), "alepha-desktop-logs-"));
    try {
      const logPath = join(dir, "app.log");
      const backupPath = join(dir, "app.log.1");
      await writeFile(backupPath, "previous");
      await writeFile(logPath, "current-payload");
      const beforeInode = (await stat(logPath)).ino;

      const provider = new NativeLogFileProvider();
      await provider.rename(logPath, backupPath);

      expect(await readFile(backupPath, "utf8")).toBe("current-payload");
      expect((await stat(backupPath)).ino).toBe(beforeInode);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("resets the cached promise in DesktopLogRotator when initialization rejects", async ({
    expect,
  }) => {
    const rotated: string[] = [];
    let attempts = 0;
    class FlakyRotator extends DesktopLogRotator {
      protected override async createLogs(): Promise<DesktopLogs> {
        attempts += 1;
        if (attempts === 1) {
          throw new AlephaError("transient init failure");
        }
        return {
          rotate: async (target: string) => {
            rotated.push(target);
          },
        } as DesktopLogs;
      }
    }

    const rotator = new FlakyRotator();
    await expect(rotator.rotate(file)).rejects.toThrow(
      "transient init failure",
    );
    await rotator.rotate(file);
    await rotator.rotate(file);

    expect(attempts).toBe(2);
    expect(rotated).toEqual([file, file]);
  });

  it("does not reopen when nothing rotated", async ({ expect }) => {
    const { logs, fs, files } = setup();
    await fs.writeFile(file, "small");
    await logs.rotate(file);
    expect(files.redirects).toEqual([]);
  });

  it("never fails the app when the file cannot be written", async ({
    expect,
  }) => {
    const { logs, files } = setup();
    files.failure = new Error("EACCES");
    const original = console.error;
    console.error = () => {};
    try {
      expect(await logs.open(file)).toBe(false);
      await expect(logs.rotate(file)).resolves.toBeUndefined();
    } finally {
      console.error = original;
    }
  });
});
