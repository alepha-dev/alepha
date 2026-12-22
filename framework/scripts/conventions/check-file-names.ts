import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { posix } from "node:path";

/**
 * Two source files of one folder whose names, extension aside, differ only
 * by case: `liveBlocks.ts` beside `LiveBlocks.tsx`. A disk that ignores case
 * (Windows, macOS) gives both the same emitted `.d.ts`, so the build fails
 * there and stays green on Linux, where Verify runs.
 */
export const findCaseTwins = (files: string[]): string[] => {
  const seen = new Map<string, string[]>();
  for (const file of files) {
    if (!/\.tsx?$/.test(file)) {
      continue;
    }
    const key = file.replace(/\.tsx?$/, "").toLowerCase();
    seen.set(key, [...(seen.get(key) ?? []), file]);
  }
  const nameOf = (file: string) => posix.basename(file).replace(/\.tsx?$/, "");
  return [...seen.values()]
    .filter((twins) => new Set(twins.map(nameOf)).size > 1)
    .map(
      (twins) =>
        `  ${twins.join("\n  ")}\n    → names that differ only by case: rename one`,
    );
};

/**
 * {@link findCaseTwins} over every file git knows under `roots`, untracked
 * ones included.
 */
export const checkFileNames = (roots: string[]): string[] =>
  findCaseTwins(
    execFileSync(
      "git",
      ["ls-files", "-z", "-co", "--exclude-standard", "--", ...roots],
      { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
    )
      .split("\0")
      .filter((file) => file && existsSync(file)),
  );

/**
 * What a script prints above the violations it stops on.
 */
export const FILE_NAMES_REASON =
  "On a disk that ignores case, two such files emit the same `.d.ts` and\n" +
  "overwrite each other: the build fails on Windows and macOS, and stays\n" +
  "green on Linux, where Verify runs.\n";
