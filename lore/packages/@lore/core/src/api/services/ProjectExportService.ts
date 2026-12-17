import { $inject } from "alepha";
import { FileService } from "alepha/api/files";
import { users } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from "alepha/server";
import { FileSystemProvider, type ZipEntry, ZipArchive } from "alepha/system";

import {
  type ProjectExport,
  projectExports,
} from "../entities/projectExports.ts";
import { type Project, projects } from "../entities/projects.ts";
import { ResourceRegistry } from "../resources/ResourceRegistry.ts";
import type { ExportFormat } from "../schemas/exportFormatSchema.ts";
import type { ExportKind } from "../schemas/exportKindSchema.ts";
import type { ProjectExportResource } from "../schemas/projectExportSchema.ts";
import type { ProjectExportStart } from "../schemas/projectExportStartSchema.ts";
import { CoreBuckets } from "./CoreBuckets.ts";
import {
  ExportBundle,
  type ExportFile,
  type ExportPart,
} from "./ExportBundle.ts";
import {
  type ExportPerson,
  type ExportSource,
  ExportSourceRegistry,
} from "./ExportSourceRegistry.ts";
import { ProjectReaderPermissions } from "./ProjectReaderPermissions.ts";
import { ProjectSecurityService } from "./ProjectSecurityService.ts";

/**
 * Project exports (#E198): an export is asked for, gated and recorded here,
 * then built by `ProjectExportJobs` into the `project-exports` bucket, where
 * its file lives a day.
 *
 * - **Gates.** Each kind needs its capability on and its permission held
 *   (`quest:read`, `epic:read`, `folio:read`), checked when the export is
 *   asked for. People are named by email only for a reader holding
 *   `member:read`, by their public name otherwise (#Q3794). A protected
 *   folio is left out and named in the manifest.
 * - **One reader.** The row, its status and its file are the requester's
 *   alone: another member asking for its id gets a 404.
 * - **Memory.** The archive is streamed into the bucket as it is written,
 *   and each file renders when the archive reaches it: what is held at once
 *   is the rows read, not the bundle.
 */
export class ProjectExportService {
  /**
   * How long a bundle stays downloadable.
   */
  public static readonly TTL_HOURS = 24;

  /**
   * How long an export may stay pending. Past it, the job that built it is
   * taken for dead (a crashed process, retries spent): the row reads failed,
   * so a waiting page or command stops, and its requester may start again.
   */
  public static readonly STALE_MINUTES = 30;

  protected readonly log = $logger();
  protected readonly users = $repository(users);
  protected readonly exports = $repository(projectExports);
  protected readonly projects = $repository(projects);
  protected readonly sources = $inject(ExportSourceRegistry);
  protected readonly bundle = $inject(ExportBundle);
  protected readonly zip = $inject(ZipArchive);
  protected readonly fs = $inject(FileSystemProvider);
  protected readonly files = $inject(FileService);
  protected readonly buckets = $inject(CoreBuckets);
  protected readonly readers = $inject(ProjectReaderPermissions);
  protected readonly security = $inject(ProjectSecurityService);
  protected readonly resources = $inject(ResourceRegistry);
  protected readonly dateTime = $inject(DateTimeProvider);

  /**
   * Record an export for `user` and answer it pending. The job that builds
   * it is the caller's to push, with the row's id.
   */
  public async create(
    user: Pick<UserAccountToken, "id" | "ownership">,
    projectId: number,
    body: ProjectExportStart,
  ): Promise<ProjectExport> {
    const project = await this.projects.getOne({
      where: { id: { eq: projectId } },
    });
    const format: ExportFormat = body.format ?? "md";
    const held = await this.readers.ofOne(user, project);
    const capabilities = await this.security.capabilitiesOf(projectId);

    const allowed = (source: ExportSource) =>
      this.security.hasCapability(capabilities, source.capability) &&
      this.readers.grants(held, source.permission) &&
      this.writes(source, format);

    let kinds: ExportKind[];
    if (body.kinds && body.kinds.length > 0) {
      kinds = [...new Set(body.kinds)];
      for (const kind of kinds) {
        const source = this.sources.get(kind);
        if (!source) {
          throw new BadRequestError(`Nothing exports ${kind} here.`);
        }
        if (!this.writes(source, format)) {
          throw new BadRequestError(
            `${kind} cannot be exported as ${format}: only quests export as csv.`,
          );
        }
        await this.security.assertCapability(projectId, source.capability, {
          action: `export ${kind}`,
        });
        if (!this.readers.grants(held, source.permission)) {
          throw new ForbiddenError(
            `Exporting ${kind} needs ${source.permission} in this project.`,
          );
        }
      }
    } else {
      kinds = this.sources
        .all()
        .filter(allowed)
        .map((source) => source.kind);
      if (kinds.length === 0) {
        throw new ForbiddenError("Nothing in this project can be exported.");
      }
    }

    const filters = body.filters ?? {};
    if (filters.epic !== undefined) await this.epicId(projectId, filters.epic);

    // One running export per member and project: each is a job and a file
    // of up to a bundle's size, so a loop of starts would queue both
    // without bound. A stale one no longer counts.
    const running = await this.exports.findMany({
      where: {
        projectId: { eq: projectId },
        requestedBy: { eq: user.id },
        status: { eq: "pending" },
      },
    });
    for (const row of running) {
      if ((await this.expire(row)).status === "pending") {
        throw new ConflictError(
          "An export of yours is already running in this project: wait for it to finish.",
        );
      }
    }

    return await this.exports.create({
      projectId,
      requestedBy: user.id,
      kinds,
      format,
      filters,
      status: "pending",
      // On the app's clock, as the stale check reads it, not the database's.
      createdAt: this.dateTime.nowISOString(),
      expiresAt: this.dateTime
        .now()
        .add(ProjectExportService.TTL_HOURS, "hour")
        .toISOString(),
    });
  }

  /**
   * Whether `source` writes `format`: every kind writes its own (`native`).
   */
  protected writes(source: ExportSource, format: ExportFormat): boolean {
    return format === "native" || source.formats.includes(format);
  }

  /**
   * The format `kind` is written in for an export of `format`: its own for
   * a `native` export (#Q4889), else the one asked for.
   */
  protected formatOf(kind: ExportKind, format: ExportFormat): "md" | "csv" {
    if (format !== "native") return format;
    return this.sources.get(kind)?.native ?? "md";
  }

  /**
   * The CSV kind a `native` export serves alone, as its file rather than a
   * zip: quests or epics asked for by themselves.
   */
  protected csvAlone(
    row: Pick<ProjectExport, "kinds" | "format">,
  ): ExportKind | undefined {
    if (row.format !== "native" || row.kinds.length !== 1) return undefined;
    const [kind] = row.kinds;
    return this.formatOf(kind, row.format) === "csv" ? kind : undefined;
  }

  /**
   * One export of `user`'s in this project, or a 404: nobody else's.
   */
  public async get(
    user: Pick<UserAccountToken, "id">,
    projectId: number,
    exportId: string,
  ): Promise<ProjectExport> {
    const row = await this.exports.findOne({
      where: {
        id: { eq: exportId },
        projectId: { eq: projectId },
        requestedBy: { eq: user.id },
      },
    });
    if (!row) throw new NotFoundError("No such export");
    return await this.expire(row);
  }

  /**
   * `row` as it stands, failed if it has been pending past `STALE_MINUTES`.
   */
  protected async expire(row: ProjectExport): Promise<ProjectExport> {
    if (row.status !== "pending") return row;
    const limit = this.dateTime
      .now()
      .subtract(ProjectExportService.STALE_MINUTES, "minute")
      .toISOString();
    if (row.createdAt > limit) return row;
    const error = "The export did not finish in time.";
    await this.exports.updateById(row.id, { status: "failed", error });
    return { ...row, status: "failed", error };
  }

  /**
   * The exports `user` asked for in this project, newest first.
   */
  public async list(
    user: Pick<UserAccountToken, "id">,
    projectId: number,
  ): Promise<ProjectExport[]> {
    return await this.exports.findMany({
      where: {
        projectId: { eq: projectId },
        requestedBy: { eq: user.id },
        expiresAt: { gt: this.dateTime.nowISOString() },
      },
      orderBy: [{ column: "createdAt", direction: "desc" }],
      limit: 20,
    });
  }

  /**
   * An export's file, for its requester, while it lasts.
   */
  public async download(
    user: Pick<UserAccountToken, "id">,
    projectId: number,
    exportId: string,
  ) {
    const row = await this.get(user, projectId, exportId);
    if (
      row.status !== "ready" ||
      !row.fileId ||
      row.expiresAt <= this.dateTime.nowISOString()
    ) {
      throw new NotFoundError("This export is not ready, or has expired");
    }
    return await this.files.streamFile(row.fileId);
  }

  public resource(
    row: ProjectExport,
    project?: Project,
  ): ProjectExportResource {
    const ready = row.status === "ready" && !!row.fileId;
    return {
      id: row.id,
      projectId: row.projectId,
      kinds: row.kinds,
      format: row.format,
      filters: row.filters,
      status: row.status,
      createdAt: row.createdAt,
      expiresAt: row.expiresAt,
      downloadUrl: ready
        ? `/api/projects/${row.projectId}/exports/${row.id}/download`
        : undefined,
      filename: row.manifest?.file
        ? this.basename(row.manifest.file)
        : project
          ? this.filename(project, row)
          : undefined,
      manifest: row.manifest,
      error: row.error,
    };
  }

  /**
   * `<project>-<date>.zip`, or `.csv`; `<project>-<date>-epics.csv` for a
   * CSV kind a `native` export serves alone.
   */
  public filename(
    project: Pick<Project, "title" | "slug">,
    row: Pick<ProjectExport, "createdAt" | "format"> &
      Partial<Pick<ProjectExport, "kinds">>,
  ): string {
    const stem = (project.slug || project.title)
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "");
    const date = row.createdAt.slice(0, 10);
    const alone = row.kinds
      ? this.csvAlone({ kinds: row.kinds, format: row.format })
      : undefined;
    if (alone) return `${stem || "project"}-${date}-${alone}.csv`;
    return `${stem || "project"}-${date}.${row.format === "csv" ? "csv" : "zip"}`;
  }

  /**
   * Build an export: read every kind, write the bundle into the bucket,
   * and mark the row ready, or failed with why.
   */
  public async build(exportId: string, signal?: AbortSignal): Promise<void> {
    const row = await this.exports.findOne({ where: { id: { eq: exportId } } });
    if (!row || row.status !== "pending") return;

    try {
      const project = await this.projects.getOne({
        where: { id: { eq: row.projectId } },
      });
      const requester = await this.requester(row.requestedBy);
      const full = this.readers.grants(
        await this.readers.ofOne(requester, project),
        "member:read",
      );
      const name = (person?: ExportPerson | null): string =>
        full
          ? (person?.email ?? person?.username ?? "")
          : (person?.username ?? person?.email?.split("@")[0] ?? "");

      const epicId =
        row.filters.epic !== undefined
          ? await this.epicId(row.projectId, row.filters.epic)
          : undefined;

      const parts = [];
      for (const kind of row.kinds) {
        const source = this.sources.get(kind);
        if (!source) continue;
        parts.push(
          await source.read({
            projectId: row.projectId,
            format: this.formatOf(kind, row.format),
            filters: row.filters,
            epicId,
            name,
            signal,
          }),
        );
      }

      const meta = {
        project: {
          id: project.id,
          slug: project.slug ?? "",
          title: project.title,
        },
        format: row.format,
        filters: row.filters,
        generatedAt: this.dateTime.nowISOString(),
        exportedBy: name(requester),
      };
      const manifest = this.bundle.manifest(parts, meta);
      const single = this.single(row, parts);
      if (single) manifest.file = single.path;

      let stream: ReadableStream<Uint8Array>;
      let type: string;
      let filename = this.filename(project, row);
      if (single) {
        const data = single.data();
        stream =
          data instanceof ReadableStream ? data : new Blob([data]).stream();
        type = single.path.endsWith(".csv") ? "text/csv" : "text/markdown";
        filename = this.basename(single.path);
      } else if (row.format === "csv" || this.csvAlone(row)) {
        const file = parts.flatMap((part) => part.files)[0];
        const data = file
          ? file.data()
          : (new Uint8Array() as Uint8Array<ArrayBuffer>);
        stream =
          data instanceof ReadableStream ? data : new Blob([data]).stream();
        type = "text/csv";
      } else {
        stream = this.zip.create(this.entries(this.bundle.files(parts, meta)));
        type = "application/zip";
      }

      const stored = await this.buckets.projectExports.upload(
        this.fs.createFile({
          stream,
          name: filename,
          type,
        }),
        {
          user: requester as UserAccountToken,
          expirationDate: row.expiresAt,
        },
      );

      await this.exports.updateById(row.id, {
        status: "ready",
        fileId: stored.id,
        manifest,
      });
    } catch (error) {
      this.log.error("Project export failed", { exportId, error });
      await this.exports.updateById(row.id, {
        status: "failed",
        error: (error instanceof Error ? error.message : String(error)).slice(
          0,
          500,
        ),
      });
    }
  }

  /**
   * Delete the rows past their expiry: the bucket dropped their file.
   */
  public async prune(now: string): Promise<void> {
    await this.exports.deleteMany({ expiresAt: { lte: now } });
  }

  /**
   * The one file to serve in place of a zip: an export of a single folio
   * by number, whose bundle holds that folio's file alone and left nothing
   * out. A reader asking for one folio wants the folio, not an archive.
   */
  protected single(
    row: Pick<ProjectExport, "kinds" | "format" | "filters">,
    parts: ExportPart[],
  ): ExportFile | undefined {
    if (row.kinds.length !== 1 || row.kinds[0] !== "folios") return undefined;
    if (this.formatOf("folios", row.format) !== "md") return undefined;
    if (row.filters.folios?.length !== 1) return undefined;
    const files = parts.flatMap((part) => part.files);
    const leftOut = parts.flatMap((part) => part.leftOut);
    if (files.length !== 1 || leftOut.length > 0) return undefined;
    return files[0];
  }

  protected basename(path: string): string {
    return path.split("/").pop() ?? path;
  }

  /**
   * The bundle's files as archive entries, each opened when the archive
   * reaches it.
   */
  protected *entries(files: ExportFile[]): Generator<ZipEntry> {
    for (const file of files) {
      yield { name: file.path, data: file.data(), method: file.method };
    }
  }

  protected async epicId(projectId: number, number: number): Promise<number> {
    const resolved = await this.resources
      .get("epic")
      ?.resolveNumbers?.(projectId, [number]);
    const id = resolved?.get(number);
    if (!id) throw new NotFoundError(`No epic E${number} in this project`);
    return Number(id);
  }

  protected async requester(
    id: string,
  ): Promise<{ id: string; email?: string; username?: string }> {
    const user = await this.users.getOne({ where: { id: { eq: id } } });
    return {
      id: user.id,
      email: user.email ?? undefined,
      username: user.username ?? undefined,
    };
  }
}
