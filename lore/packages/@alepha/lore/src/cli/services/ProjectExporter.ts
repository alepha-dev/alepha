import type { ProjectExportController } from "@lore/core/api";
import type {
  ProjectExportResource,
  ProjectExportStart,
} from "@lore/core/schemas";
import { $inject } from "alepha";
import { CommandError } from "alepha/command";
import { DateTimeProvider } from "alepha/datetime";
import { $client } from "alepha/server/links";
import { FileSystemProvider } from "alepha/system";

import { LoreClientService } from "./LoreClientService.ts";
import type { LorePrint } from "./LoreOutput.ts";

/**
 * A project export from a shell (#E198): start it, wait for the job that
 * builds it, and save the file. `lore export`, `lore epic export` and
 * `lore folio export --md` are this, with different kinds and filters.
 *
 * The file is read from the export's download link as raw bytes and written
 * as it arrives, as `AttachmentDownloader` does: `HttpClient` would parse a
 * Markdown or CSV body as text.
 */
export class ProjectExporter {
  protected readonly fs = $inject(FileSystemProvider);
  protected readonly client = $inject(LoreClientService);
  protected readonly dateTime = $inject(DateTimeProvider);

  /**
   * ⚠️ Declared after `client`: a field initializer reading another field
   * sees `undefined` if that field is declared below it.
   */
  protected readonly api = $client<ProjectExportController>(
    this.client.scope(),
  );

  /**
   * How often the status is read while the job runs.
   */
  protected pollMillis = 1_000;

  /**
   * How long to wait for the job before giving up: its own timeout.
   */
  protected timeoutMillis = 10 * 60_000;

  /**
   * Start an export, wait for it, and write its file to `out` (a file, or a
   * directory to put it in), or to `fallback` in `root` when absent.
   * `started` is called once the job is queued, with the export's id.
   * `accept` sees the finished export before anything is written, and
   * throws to refuse it.
   */
  public async run(input: {
    projectId: number;
    body: ProjectExportStart;
    root: string;
    out?: string;
    fallback?: (resource: ProjectExportResource) => string;
    started?: (resource: ProjectExportResource) => void;
    accept?: (resource: ProjectExportResource) => void;
  }): Promise<ProjectExported> {
    const started = await this.api.startProjectExport({
      params: { id: input.projectId },
      body: input.body,
    });
    input.started?.(started);

    const ready = await this.wait(input.projectId, started.id);
    input.accept?.(ready);
    const name =
      input.fallback?.(ready) ?? ready.filename ?? `export-${ready.id}.zip`;
    const path = await this.target(input.root, name, input.out);
    await this.save(ready, path);
    return { export: ready, path };
  }

  /**
   * The manifest as JSON, or one line: where the file went and what it
   * holds.
   */
  public report(
    print: LorePrint,
    output: string,
    result: ProjectExported,
  ): void {
    const { manifest } = result.export;
    if (output === "json") {
      print(JSON.stringify(manifest ?? {}, null, 2));
      return;
    }
    const counts = manifest?.counts;
    const held = counts
      ? (
          [
            [counts.quests, "quest"],
            [counts.epics, "epic"],
            [counts.folios, "folio"],
            [counts.attachments, "attachment"],
          ] as const
        )
          .filter(([n]) => n > 0)
          .map(([n, word]) => `${n} ${word}${n === 1 ? "" : "s"}`)
          .join(", ")
      : "";
    const left = manifest?.leftOut.length ?? 0;
    print(
      `Saved ${result.path}${held ? ` (${held})` : ""}${left ? `; ${left} left out, listed in manifest.json` : ""}`,
    );
  }

  protected async wait(
    projectId: number,
    exportId: string,
  ): Promise<ProjectExportResource> {
    const deadline = this.dateTime.now().valueOf() + this.timeoutMillis;
    for (;;) {
      const status = await this.api.getProjectExport({
        params: { id: projectId, exportId },
      });
      if (status.status === "ready") return status;
      if (status.status === "failed") {
        throw new CommandError(
          `The export failed: ${status.error ?? "no reason given"}`,
        );
      }
      if (this.dateTime.now().valueOf() > deadline) {
        throw new CommandError(
          `The export ${exportId} is still pending; it is kept a day, and lore export can be run again.`,
        );
      }
      await this.dateTime.wait(this.pollMillis);
    }
  }

  /**
   * `out` as given when it names a file, inside it when it is a directory,
   * `name` in `root` when absent.
   */
  protected async target(
    root: string,
    name: string,
    out: string | undefined,
  ): Promise<string> {
    const dir = root.replace(/\/$/, "");
    if (!out) return `${dir}/${name}`;
    const path = out.startsWith("/") ? out : `${dir}/${out}`;
    if (out.endsWith("/") || (await this.isDirectory(path))) {
      return `${path.replace(/\/$/, "")}/${name}`;
    }
    return path;
  }

  protected async isDirectory(path: string): Promise<boolean> {
    try {
      return (await this.fs.stat(path)).isDirectory;
    } catch {
      return false;
    }
  }

  protected async save(
    ready: ProjectExportResource,
    path: string,
  ): Promise<void> {
    if (!ready.downloadUrl) {
      throw new CommandError(`The export ${ready.id} has no download link`);
    }
    const response = await fetch(
      `${this.client.hostname()}${ready.downloadUrl}`,
      { headers: { authorization: await this.client.authorization() } },
    );
    if (!response.ok || !response.body) {
      throw new CommandError(
        `Downloading the export failed: HTTP ${response.status} ${response.statusText}`,
      );
    }
    const parent = path.slice(0, path.lastIndexOf("/"));
    if (parent) await this.fs.mkdir(parent, { recursive: true });
    await this.fs.writeFile(
      path,
      this.fs.createFile({ response, name: ready.filename ?? "export" }),
    );
  }
}

export interface ProjectExported {
  export: ProjectExportResource;
  /**
   * Where the file was written.
   */
  path: string;
}
