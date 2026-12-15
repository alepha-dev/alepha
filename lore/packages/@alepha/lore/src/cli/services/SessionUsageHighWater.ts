import { $env, $inject, z } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { FileSystemProvider } from "alepha/system";

/**
 * The last model call `lore quest usage add` counted in each session log
 * (#E212, #Q5137): the next count starts after it, so two quests worked in
 * one session, each recorded in turn, never count the same call twice.
 *
 * One file under the CLI's directory (`~/.alepha/lore-usage.json`), keyed by
 * the log's path; only an id and a time per log, never its content. The
 * oldest marks go past {@link MAX}.
 */
export class SessionUsageHighWater {
  protected readonly fs = $inject(FileSystemProvider);
  protected readonly dateTime = $inject(DateTimeProvider);

  protected readonly env = $env(
    z.object({
      HOME: z.text({ default: "", secret: false }).optional(),
      USERPROFILE: z.text({ default: "", secret: false }).optional(),
    }),
  );

  public static readonly DIR = ".alepha";
  public static readonly FILE = "lore-usage.json";
  public static readonly MAX = 200;

  public async get(
    path: string,
  ): Promise<{ id: string; at?: string } | undefined> {
    const marks = await this.load();
    const mark = marks[path];
    return mark
      ? { id: mark.id, ...(mark.at ? { at: mark.at } : {}) }
      : undefined;
  }

  public async set(path: string, mark: { id: string; at?: string }) {
    const marks = await this.load();
    marks[path] = { ...mark, savedAt: this.dateTime.nowISOString() };
    const kept = Object.entries(marks)
      .sort(([, a], [, b]) => b.savedAt.localeCompare(a.savedAt))
      .slice(0, SessionUsageHighWater.MAX);
    const dir = this.dir();
    await this.fs.mkdir(dir, { recursive: true, mode: 0o700 });
    await this.fs.writeJsonFile(this.file(), {
      version: 1,
      sessions: Object.fromEntries(kept),
    });
  }

  protected async load(): Promise<
    Record<string, { id: string; at?: string; savedAt: string }>
  > {
    try {
      if (!(await this.fs.exists(this.file()))) return {};
      const value = JSON.parse(await this.fs.readTextFile(this.file()));
      return value && typeof value.sessions === "object" ? value.sessions : {};
    } catch {
      return {};
    }
  }

  protected dir(): string {
    return this.fs.join(
      this.env.HOME || this.env.USERPROFILE || "",
      SessionUsageHighWater.DIR,
    );
  }

  protected file(): string {
    return this.fs.join(this.dir(), SessionUsageHighWater.FILE);
  }
}
