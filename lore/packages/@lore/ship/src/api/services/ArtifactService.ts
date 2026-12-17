import {
  APP_NAME_MAX_LENGTH,
  APP_NAME_PATTERN,
  RELEASE_TAG_MAX_LENGTH,
  RELEASE_TAG_PATTERN,
} from "@lore/core/schemas";
import { $inject, type FileLike } from "alepha";
import { FileService } from "alepha/api/files";
import { $repository } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  HttpError,
} from "alepha/server";

import { type Artifact, artifacts } from "../entities/artifacts.ts";
import { deployments } from "../entities/deployments.ts";
import {
  type ArtifactAssetList,
  artifactAssetListSchema,
} from "../schemas/artifactAssetListSchema.ts";
import type { ArtifactManifest } from "../schemas/artifactManifestSchema.ts";
import { ArtifactLimits } from "./ArtifactLimits.ts";
import { ArtifactSchemaStore } from "./ArtifactSchemaStore.ts";
import { ArtifactTarReader } from "./ArtifactTarReader.ts";
import { DeployAssetCache } from "./DeployAssetCache.ts";
import { ImageRegistryClient } from "./ImageRegistryClient.ts";
import { RegistryCredentialService } from "./RegistryCredentialService.ts";

/**
 * Everything that writes, reads or reclaims an artifact.
 *
 * The controller is the gate and the wire shape; this is where "what does
 * pushing mean" lives, because three callers will eventually ask - the CLI,
 * the MCP tools and the app page - and only one of them should be allowed to
 * decide it.
 *
 * ## The push, in order, and the order matters
 *
 * 1. hash the bytes,
 * 2. read the manifest out of them,
 * 3. look for the row this key already has,
 * 4. only then write anything.
 *
 * Hashing first is what makes a re-push of identical bytes free rather than a
 * second copy in the bucket, and reading the manifest before the write is what
 * keeps a malformed artifact from ever getting a row. A push that fails leaves
 * neither a row nor an object.
 */
export class ArtifactService {
  protected readonly rows = $repository(artifacts);
  protected readonly reader = $inject(ArtifactTarReader);
  protected readonly registry = $inject(ImageRegistryClient);
  protected readonly files = $inject(FileService);
  protected readonly registryCredentials = $inject(RegistryCredentialService);
  protected readonly assetCache = $inject(DeployAssetCache);
  protected readonly schemas = $inject(ArtifactSchemaStore);
  protected readonly runs = $repository(deployments);
  protected readonly limits = $inject(ArtifactLimits);

  /**
   * Store a build, or recognise that it is already stored.
   *
   * ## ⚠️ `latest` is mutable. Every other tag is write-once
   *
   * A pinned tag that already holds DIFFERENT bytes is a conflict, not an
   * overwrite. An artifact is what a deploy later fetches by digest, so a tag
   * that quietly changed underneath one would make "which version is running
   * here" unanswerable - the one question content addressing exists to answer.
   * `force` is for the case that actually happens: tagged the wrong commit.
   *
   * {@link MUTABLE_TAG} is the exception, and it is also **the whole retention
   * policy**. Pushing `latest` replaces it in place: one row, one stored
   * object, the previous bytes reclaimed on the way through. That answers
   * "keep only the last build" with no sweep job, no cap and nothing to
   * schedule - which is why there is no `ArtifactJobs` beside this.
   *
   * Rollback is not what that costs. Cloudflare keeps every uploaded Worker
   * version server-side, so a fast rollback never needs an old artifact; and a
   * build worth returning to is a build worth pinning a real tag on.
   */
  public async push(input: ArtifactPushInput): Promise<ArtifactPushResult> {
    // Read before anything is stored, so a malformed list refuses the push
    // rather than leaving an archive without the list its pusher meant.
    const assets = input.assets
      ? await this.assetListOf(input.assets)
      : undefined;
    const result = await this.storeArchive(input);
    // ⚠️ After the row, and on every path, the idempotent re-push included:
    // the asset list and schema are keyed by the archive's digest and this
    // project, independent of each other, so they write in parallel (#Q5397).
    const auxWrites: Promise<unknown>[] = [];
    if (assets) {
      auxWrites.push(
        this.assetCache.storePushed(
          ArtifactService.BUCKET,
          input.projectId,
          result.artifact.sha256,
          assets,
        ),
      );
    }
    // The schema the build expects (#Q3542), for a later rollback to compare
    // with the live one. Same keying as the asset list, and never a refusal.
    if (input.schema) {
      auxWrites.push(
        this.schemas.storePushed(
          ArtifactService.BUCKET,
          input.projectId,
          result.artifact.sha256,
          input.schema,
        ),
      );
    }
    if (auxWrites.length > 0) {
      await Promise.all(auxWrites);
    }
    return result;
  }

  /**
   * Drop an archive's stored schema, unless a run deployed those bytes.
   *
   * ⚠️ **It outlives its archive on purpose.** Replacing `latest` reclaims the
   * previous bytes, but a fast rollback to the run that deployed them needs no
   * bytes, only Cloudflare's version and this schema (#Q3542). Dropping it
   * with the archive would make the schema check vanish for exactly the
   * `latest`-only projects that roll back the most. Bounded all the same: one
   * small file per digest some run deployed.
   */
  protected async dropSchemaUnlessDeployed(artifact: Artifact): Promise<void> {
    const deployed = await this.runs.findOne({
      where: {
        projectId: { eq: artifact.projectId },
        sha256: { eq: artifact.sha256 },
      },
    });
    if (!deployed) {
      await this.schemas.remove(
        ArtifactService.BUCKET,
        artifact.projectId,
        artifact.sha256,
      );
    }
  }

  /**
   * The asset list a push carried (#Q3381), validated.
   *
   * ⚠️ A 400 when it is not one, rather than a push that silently drops it:
   * the pusher meant the deploy to use it, and a CLI that writes a list this
   * Lore cannot read should be told.
   */
  protected async assetListOf(file: FileLike): Promise<ArtifactAssetList> {
    if (file.size > ArtifactService.MAX_ASSET_LIST_BYTES) {
      throw new BadRequestError(
        "The asset list sent with this push is larger than this registry reads.",
      );
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(await file.text());
    } catch {
      throw new BadRequestError(
        "The asset list sent with this push is not valid JSON.",
      );
    }
    const list = artifactAssetListSchema.safeParse(parsed);
    if (!list.success) {
      throw new BadRequestError(
        "The asset list sent with this push is not one this Lore can read. Push without it, or with a current `lore` CLI.",
      );
    }
    return list.data;
  }

  /**
   * The largest asset list a push may carry: ~25,000 assets.
   */
  protected static readonly MAX_ASSET_LIST_BYTES = 4 * 1024 * 1024;

  protected async storeArchive(
    input: ArtifactPushInput,
  ): Promise<ArtifactPushResult> {
    const app = this.normalizeApp(input.app);
    const tag = this.normalizeTag(input.tag);

    const bytes = await this.bytesOf(input.file);
    if (bytes.length === 0) {
      throw new BadRequestError("The artifact is empty.");
    }

    const sha256 = await this.digest(bytes);
    // ⚠️ **The archive's own manifest, always, checked against the one sent
    // beside it** (#Q3388). Until then a sent manifest was taken instead of
    // reading the archive (#Q2681), and it decided runtime and host
    // matching, the `runtimes` column, sigil provisioning and the secrets
    // listed for the copy before any deploy compared it with the bytes; a Bay
    // deploy never compared it at all. Reading it is cheap now: native zstd,
    // stopping at the manifest, which `alepha pack` writes near the front.
    // So the row only ever holds what the archive says, whatever its size:
    // one too large for the column is still checked here, and dropped from
    // the column rather than kept unverified.
    const manifest = await this.reader.readManifest(bytes);
    if (
      input.manifest &&
      this.canonical(input.manifest) !== this.canonical(manifest)
    ) {
      throw new BadRequestError(
        `The manifest sent with this push does not match the ${ArtifactTarReader.MANIFEST_PATH} inside the archive. Push the build again, from one \`alepha build\`.`,
      );
    }

    const runtimes: string[] = manifest.runtimes.map((slice) => slice.runtime);
    const primary = runtimes[0];

    // ⚠️ Every ARCHIVE of this tag, not the one row the key names: a runtime
    // lives in at most one archive per tag (#Q2462), and a `node,workerd` push
    // collides with a `workerd` archive whose primary is not `node`. The
    // format clause keeps a node IMAGE of the same tag out of it: an image is
    // a reference, and replacing one with a tarball is a different act.
    const archives = await this.rows.findMany({
      where: {
        projectId: { eq: input.projectId },
        app: { eq: app },
        tag: { eq: tag },
        format: { eq: ArtifactService.ARCHIVE },
      },
    });
    const overlapping = archives.filter((row) =>
      ArtifactService.runtimesOf(row).some((runtime) =>
        runtimes.includes(runtime),
      ),
    );
    const existing = overlapping.find((row) => row.runtime === primary);

    // Identical bytes under an identical key is the same push happening twice -
    // a re-run of a job, a retried step - and answering it with a conflict
    // would turn an idempotent pipeline red for succeeding. It comes FIRST, so
    // re-pushing `latest` unchanged replaces nothing and churns no storage.
    if (
      existing &&
      existing.sha256 === sha256 &&
      overlapping.length === 1 &&
      this.sameRuntimes(ArtifactService.runtimesOf(existing), runtimes)
    ) {
      return { artifact: existing, stored: false };
    }

    if (
      overlapping.length > 0 &&
      tag !== ArtifactService.MUTABLE_TAG &&
      !input.force
    ) {
      const taken = [
        ...new Set(
          overlapping.flatMap((row) =>
            ArtifactService.runtimesOf(row).filter((runtime) =>
              runtimes.includes(runtime),
            ),
          ),
        ),
      ];
      throw new ConflictError(
        `${app} ${tag} already holds a build for ${taken.join(", ")} (${overlapping.map((row) => row.sha256.slice(0, 12)).join(", ")}). Every tag but \`${ArtifactService.MUTABLE_TAG}\` is write-once - push --force to move it.`,
      );
    }

    // `latest`, or a forced push: the new archive takes over every runtime it
    // carries. The row sharing its primary is replaced in place, and any other
    // archive it overlaps is dropped with its bytes, so no runtime of this tag
    // resolves to two builds.
    const superseded = overlapping.filter((row) => row !== existing);

    // ⚠️ After the idempotent re-push and the conflict, before any write: a
    // push that adds nothing is never refused for a cap (a CI retry of bytes
    // already stored included, whatever an admin lowered since), and a
    // refused one stores nothing.
    await this.assertArchiveSize(bytes.length);
    await this.assertRoom(input.projectId, {
      adds: existing ? 0 : 1,
      drops: superseded.length,
      bytes: bytes.length,
      freed: [existing, ...superseded].reduce(
        (sum, row) => sum + (row?.size ?? 0),
        0,
      ),
    });

    if (existing) {
      const artifact = await this.replace(existing, {
        projectId: input.projectId,
        app,
        tag,
        sha256,
        size: bytes.length,
        commitSha: input.commitSha,
        dirty: input.dirty,
        file: input.file,
        manifest,
        user: input.user,
      });
      await this.dropAll(superseded);
      return { artifact, stored: true };
    }

    const stored = await this.files.uploadFile(input.file, {
      bucket: ArtifactService.BUCKET,
      tags: [`project:${input.projectId}`, `app:${app}`, `tag:${tag}`],
      // Who pushed it, for the Storage page (#Q4541). The bucket is declared
      // `userQuota: false`, so this does not charge their quota.
      user: input.user,
    });

    // The row goes in last. The reverse order leaves, on a failure in between,
    // a row pointing at bytes that were never stored - which every reader
    // would render as an artifact that exists and cannot be fetched.
    let artifact: Artifact;
    try {
      artifact = await this.rows.create({
        projectId: input.projectId,
        app,
        tag,
        runtime: primary,
        runtimes,
        format: ArtifactService.ARCHIVE,
        sha256,
        size: bytes.length,
        fileId: stored.id,
        commitSha: input.commitSha,
        ...(input.dirty === undefined ? {} : { dirty: input.dirty }),
        manifest: this.serialise(manifest),
      });
    } catch (error) {
      await this.files.deleteFile(stored.id);
      throw error;
    }
    await this.dropAll(superseded);
    return { artifact, stored: true };
  }

  /**
   * Refuse an archive past the project's per-archive cap (#Q4542).
   *
   * A 413 rather than a 400: the archive is well formed, only too large, and
   * the remedy is a smaller build or a raised limit, not a different request.
   */
  protected async assertArchiveSize(size: number): Promise<void> {
    const max = await this.limits.maxArtifactBytes();
    if (size > max) {
      throw new HttpError(
        { status: 413 },
        {
          message: `This archive is ${ArtifactLimits.megabytes(size)}, past the ${ArtifactLimits.megabytes(max)} one artifact may weigh. Push a smaller build, or ask an admin to raise maxArtifactBytes in lore.artifact.limits.`,
        },
      );
    }
  }

  /**
   * Refuse a push that would take the project past its row count or its
   * archives' total (#Q4542).
   *
   * - `adds` is the rows the push creates (0 for a replace, which updates a
   *   row in place) and `drops` the superseded rows it deletes. The count
   *   is checked only when the push grows it, so a re-push, a `latest`
   *   replace or a `--force` never meets it unless it leaves more rows.
   * - `bytes` is what the push stores and `freed` what it reclaims: the
   *   replaced row and every superseded one. The total is checked as
   *   `current - freed + bytes`, and only when the push grows it, so a push
   *   that shrinks the registry goes through even over a lowered cap.
   */
  protected async assertRoom(
    projectId: number,
    change: { adds: number; drops: number; bytes: number; freed: number },
  ): Promise<void> {
    const remedy =
      "Delete old artifacts to free room, or ask an admin to raise it in lore.artifact.limits.";
    // Only when the push grows the row count: a forced push that adds one
    // row and drops one superseded archive changes nothing, and must not
    // meet a cap an admin lowered below what the project already holds.
    if (change.adds > change.drops) {
      const max = await this.limits.maxArtifactsPerProject();
      const count = await this.rows.count({ projectId: { eq: projectId } });
      if (count - change.drops + change.adds > max) {
        throw new ForbiddenError(
          `This project holds ${count} artifacts, and maxArtifactsPerProject is ${max}. ${remedy}`,
        );
      }
    }
    if (change.bytes > change.freed) {
      const max = await this.limits.maxBytesPerProject();
      const [total] = await this.rows.aggregate({
        select: { size: { sum: true } },
        where: {
          projectId: { eq: projectId },
          format: { eq: ArtifactService.ARCHIVE },
        },
      });
      const current = Number(total?.size.sum ?? 0);
      const after = current - change.freed + change.bytes;
      if (after > max) {
        throw new HttpError(
          { status: 413 },
          {
            message: `This project's archives hold ${ArtifactLimits.megabytes(current)}, and this push would take them to ${ArtifactLimits.megabytes(after)}, past maxBytesPerProject (${ArtifactLimits.megabytes(max)}). ${remedy}`,
          },
        );
      }
    }
  }

  /**
   * The commit snapshot a deployment row takes from the artifact it ships
   * (#E154): `commitSha` and `dirty`, written once and never updated, so the
   * copy's live quest set survives `latest` being replaced. Every path that
   * queues a deployment from an artifact spreads this, the stack member's
   * included.
   */
  public static commitOf(artifact: Pick<Artifact, "commitSha" | "dirty">): {
    commitSha?: string;
    dirty?: boolean;
  } {
    return {
      ...(artifact.commitSha
        ? { commitSha: artifact.commitSha.toLowerCase() }
        : {}),
      ...(artifact.dirty === undefined || artifact.dirty === null
        ? {}
        : { dirty: artifact.dirty }),
    };
  }

  /**
   * Every runtime an artifact row can run on, in declared order.
   *
   * An archive answers its `runtimes` list; an image, which has one runtime
   * from its label and no list, answers `[runtime]`. Every reader goes through
   * this, so none of them has to know which rows carry the column.
   */
  public static runtimesOf(
    artifact: Pick<Artifact, "runtime" | "runtimes">,
  ): string[] {
    return artifact.runtimes?.length ? artifact.runtimes : [artifact.runtime];
  }

  /**
   * Whether two runtime lists are the same slices in the same order. Order
   * matters: it decides the primary.
   */
  protected sameRuntimes(a: string[], b: string[]): boolean {
    return a.length === b.length && a.every((runtime, i) => runtime === b[i]);
  }

  /**
   * Drop archives a newer push took every runtime from, bytes included.
   */
  protected async dropAll(rows: Artifact[]): Promise<void> {
    for (const row of rows) {
      await this.delete(row);
    }
  }

  /**
   * Record a container image, or recognise that it is already recorded.
   *
   * The sibling of {@link push}, and deliberately a separate method for the
   * same reason `lore artifacts push-image` is a separate verb: this shares
   * none of the tarball machinery and none of its failure modes. Nothing is
   * uploaded, nothing is hashed here, and no bytes are ever stored - the row
   * records a reference, and `ImageRegistryClient` is what turns that
   * reference into facts by reading the image's own claims.
   *
   * ## ⚠️ No runtime and no platform on the input, and there must never be
   *
   * The runtime comes from the image's `dev.alepha.runtime` label and the
   * platforms are inside the index. Neither is the pusher's to declare, which
   * is the same rule {@link push} follows by reading `dist/manifest.json`
   * rather than accepting a form field.
   *
   * ## Write once, `--force` to move, `latest` excepted
   *
   * Identical to the archive rule, and for the identical reason: an artifact
   * is what answers "which version is running here", and a tag that quietly
   * changed underneath one makes that unanswerable.
   *
   * ⚠️ **The no-op needs BOTH the digest and the reference to match**, where
   * the archive path decides on `sha256` alone. The same image published under
   * two references is a genuinely different answer to "what do I pull", and
   * treating it as a re-push would leave the row naming a string that is no
   * longer what CI pushed.
   */
  public async pushImage(
    input: ArtifactImagePushInput,
  ): Promise<ArtifactPushResult> {
    const app = this.normalizeApp(input.app);
    const tag = this.normalizeTag(input.tag);

    // A private registry is read with the project's own credential for its
    // host, when it holds one (#Q2693). The host is read from the reference
    // the same way the client will parse it; an absent credential falls back
    // to the anonymous allowlist.
    const host = input.reference.trim().split("/")[0]?.toLowerCase() ?? "";
    const credential = await this.registryCredentials.open(
      input.projectId,
      host,
    );
    const image = await this.registry.read(
      input.reference,
      { digest: input.digest },
      { credential },
    );

    // ⚠️ Refused by NAME rather than stored. A Worker does not run in a
    // container, so this row is impossible rather than merely unusual, and a
    // registry that can hold an impossible row is one somebody has to debug
    // later. Note the check is here and not at build time: refusing
    // `target: docker` with `runtime: workerd` in the CLI is a framework
    // behaviour change with its own blast radius, and this is the only moment
    // the combination actually matters.
    if (image.runtime === ArtifactService.CONTAINERLESS_RUNTIME) {
      throw new BadRequestError(
        `${image.reference} declares \`${ImageRegistryClient.RUNTIME_LABEL}: ${image.runtime}\`, and a Worker does not run in a container. Build the image with a \`node\` or \`bun\` runtime, or push the workerd build as an archive with \`lore artifacts push\`.`,
      );
    }

    const existing = await this.rows.findOne({
      where: {
        projectId: { eq: input.projectId },
        app: { eq: app },
        tag: { eq: tag },
        runtime: { eq: image.runtime },
        format: { eq: ArtifactService.IMAGE },
      },
    });

    if (existing) {
      if (
        existing.sha256 === image.digest &&
        existing.reference === image.reference
      ) {
        // A re-run of a release job, which must exit 0 rather than turn an
        // idempotent pipeline red for succeeding.
        return { artifact: existing, stored: false };
      }

      if (tag !== ArtifactService.MUTABLE_TAG && !input.force) {
        throw new ConflictError(
          `${app} ${tag} (${image.runtime}, image) already names ${existing.reference ?? "another image"} at ${existing.sha256.slice(0, 12)}. Every tag but \`${ArtifactService.MUTABLE_TAG}\` is write-once - push --force to move it.`,
        );
      }

      return {
        artifact: await this.rows.updateById(existing.id, {
          reference: image.reference,
          sha256: image.digest,
          // ⚠️ `null` for the same reason the archive replace uses it: the
          // ORM reads an explicit `undefined` as an absent key, so a
          // re-push whose image answers no size would leave the row stating
          // the size of bytes it no longer names.
          size: image.size ?? null,
          commitSha: input.commitSha ?? null,
          manifest: this.serialiseDocument(image.document) ?? null,
        }),
        stored: true,
      };
    }

    // A new row: an image stores no bytes, but it is a row all the same.
    await this.assertRoom(input.projectId, {
      adds: 1,
      drops: 0,
      bytes: 0,
      freed: 0,
    });

    return {
      artifact: await this.rows.create({
        projectId: input.projectId,
        app,
        tag,
        runtime: image.runtime,
        format: ArtifactService.IMAGE,
        reference: image.reference,
        sha256: image.digest,
        // Absent is a normal row, never an error: the size is best effort and
        // every surface renders N/A for a variant that has none.
        size: image.size,
        // ⚠️ No `fileId`. Lore stores no bytes for an image, which is what
        // makes this whole path cheap and what `HostPullController` and
        // `DeployRunner` both check before reaching for one.
        commitSha: input.commitSha,
        manifest: this.serialiseDocument(image.document),
      }),
      stored: true,
    };
  }

  /**
   * The registry document as the column holds it, or nothing when it will not
   * fit - the same rule {@link serialise} applies to a build manifest, and for
   * the same reason: absent already means "unknown" to every reader, while a
   * truncated document is JSON nobody can parse.
   *
   * An OCI index is about a kilobyte against a 64 KB ceiling, so this
   * normally does nothing. It exists because `ImageRegistryClient` will read
   * up to 256 KB and the column will not hold that.
   */
  protected serialiseDocument(document: string): string | undefined {
    return document.length > ArtifactService.MAX_MANIFEST_BYTES
      ? undefined
      : document;
  }

  /**
   * Point an existing key at new bytes, and reclaim the old ones.
   *
   * Upload, then update, then delete - and the order is the whole method. The
   * reverse leaves, on a failure in between, a row resolving to bytes that are
   * already gone, which every reader renders as an artifact that exists and
   * cannot be fetched. This order can only leak an object, which costs money
   * and lies to nobody.
   *
   * That property survives two pushes racing, which is why there is no lock
   * here. Both read the same row, both upload, and whichever updates last
   * wins: the row ends up pointing at one of the two objects that certainly
   * exists, and the loser's upload is orphaned. A dangling row is the failure
   * worth preventing, and this order cannot produce one.
   */
  protected async replace(
    existing: Artifact,
    next: {
      projectId: number;
      app: string;
      tag: string;
      sha256: string;
      size: number;
      commitSha?: string;
      dirty?: boolean;
      file: FileLike;
      manifest: ArtifactManifest;
      user?: UserAccountToken;
    },
  ): Promise<Artifact> {
    const stored = await this.files.uploadFile(next.file, {
      bucket: ArtifactService.BUCKET,
      tags: [`project:${next.projectId}`, `app:${next.app}`, `tag:${next.tag}`],
      user: next.user,
    });

    let updated: Artifact;
    try {
      updated = await this.rows.updateById(existing.id, {
        // The slices move with the bytes: a forced push of `node,workerd` over
        // a `node` archive now carries both.
        runtimes: next.manifest.runtimes.map((slice) => slice.runtime),
        sha256: next.sha256,
        size: next.size,
        fileId: stored.id,
        // ⚠️ `null`, not `undefined`. The ORM reads an explicit
        // `undefined` as an absent key and leaves the column alone, so a
        // replace pushed without a commit would leave the row still naming the
        // commit that produced the PREVIOUS bytes - a claim nothing else in
        // the system could contradict.
        commitSha: next.commitSha ?? null,
        // Same `null` rule: the flag describes the bytes, and moves with them.
        dirty: next.dirty ?? null,
        // ⚠️ Rewritten with the bytes. A `--force` swaps what this tag points
        // at, and a row still describing the PREVIOUS build is worse than one
        // describing none: every reader would trust it.
        manifest: this.serialise(next.manifest) ?? null,
      });
    } catch (error) {
      await this.files.deleteFile(stored.id);
      throw error;
    }

    // Replacing `latest` IS the retention policy: the previous bytes, cached
    // asset list and unused schema are independent and go in parallel (#Q5397).
    const cleanup: Promise<unknown>[] = [];
    if (existing.fileId) {
      cleanup.push(this.files.deleteFile(existing.fileId));
    }
    cleanup.push(
      this.assetCache.remove(
        ArtifactService.BUCKET,
        existing.sha256,
        existing.projectId,
      ),
    );
    if (existing.sha256 !== next.sha256) {
      cleanup.push(this.dropSchemaUnlessDeployed(existing));
    }
    await Promise.all(cleanup);
    return updated;
  }

  /**
   * The upload's bytes, read through its stream rather than `arrayBuffer()`.
   *
   * ⚠️ A multipart file part already holds its bytes, and `arrayBuffer()`
   * hands back a COPY of them, while its stream enqueues the very buffer it
   * holds. On Lore's own push that copy was another 6 MB in an isolate already
   * near its ceiling (#Q2681). A stream that arrives in pieces is joined once.
   */
  protected async bytesOf(file: FileLike): Promise<Uint8Array> {
    const reader = (
      file.stream() as unknown as ReadableStream<Uint8Array>
    ).getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      chunks.push(next.value);
      size += next.value.length;
    }
    if (chunks.length === 1) {
      return chunks[0]!;
    }
    const bytes = new Uint8Array(size);
    let at = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, at);
      at += chunk.length;
    }
    return bytes;
  }

  /**
   * The manifest as the column holds it, or nothing when it will not fit.
   *
   * ⚠️ A manifest past the column's ceiling is dropped rather than truncated
   * or refused. Truncating stores JSON that no reader can parse; refusing
   * would fail a push over a field nothing needs yet. Absent already means
   * "unknown" to every reader, which is exactly what an unstorable manifest
   * is.
   */
  /**
   * JSON with every object's keys sorted, so two serialisations of one
   * document compare equal.
   */
  protected canonical(value: unknown): string {
    return JSON.stringify(value, (_key, entry: unknown) =>
      entry && typeof entry === "object" && !Array.isArray(entry)
        ? Object.fromEntries(
            Object.entries(entry as Record<string, unknown>).sort(([a], [b]) =>
              a < b ? -1 : a > b ? 1 : 0,
            ),
          )
        : entry,
    );
  }

  protected serialise(manifest: ArtifactManifest): string | undefined {
    // `surface`, the build list of controllers and primitives (#Q3401), is
    // left out of the column: it runs past 64 KB on Lore itself (136 KB,
    // 2026-11-11), which would drop the whole manifest and every field a
    // deploy reads from it. The archive's own `manifest.json` keeps it.
    const { surface: _surface, ...stored } = manifest as ArtifactManifest & {
      surface?: unknown;
    };
    const json = JSON.stringify(stored);
    return json.length > ArtifactService.MAX_MANIFEST_BYTES ? undefined : json;
  }

  /**
   * Matches the column's own `max`, and is the reason {@link serialise} can
   * drop rather than let the insert fail.
   */
  public static readonly MAX_MANIFEST_BYTES = 65_536;

  /**
   * Every artifact of one project, newest first, optionally narrowed to one
   * app or one tag.
   *
   * ⚠️ Ordered by `updatedAt`, and by neither of the two columns that look
   * more obvious.
   *
   * Not `tag`: a tag is a text column, so SQL would sort `1.10.0` above
   * `1.9.0`. The registry has no opinion about version ordering and must not
   * pretend to one - the same trap that put `optional` above `high` on Lore's
   * own board for its whole life.
   *
   * Not `createdAt` either: `latest` is replaced in place, so its `createdAt`
   * is the day that tag first existed. For a tag that moves daily, ordering by
   * it buries today's build under every pinned version pushed since.
   */
  public async list(query: ArtifactQuery): Promise<Artifact[]> {
    return this.rows.findMany({
      where: {
        projectId: { eq: query.projectId },
        ...(query.app ? { app: { eq: this.normalizeApp(query.app) } } : {}),
        ...(query.tag ? { tag: { eq: query.tag } } : {}),
      },
      orderBy: [{ column: "updatedAt", direction: "desc" }],
      limit: query.limit ?? ArtifactService.DEFAULT_LIMIT,
      offset: query.offset,
    });
  }

  /**
   * The same listing, with every runtime of a tag folded into one entry.
   *
   * This is what every read surface renders, and it is grouped here rather
   * than in each of them: `(app, tag, runtime)` being the key is what makes
   * `1.2.3` one release with two variants, and three components each
   * reassembling that from a flat list is three chances to render it as two
   * releases.
   *
   * Groups keep the row order, so the newest push is first; variants inside a
   * group are sorted by `(runtime, format)` - the whole key minus the project,
   * app and tag - so a group does not reshuffle between two reads that pushed
   * nothing.
   */
  public async listGrouped(query: ArtifactQuery): Promise<ArtifactListing> {
    const limit = query.limit ?? ArtifactService.DEFAULT_LIMIT;
    const rows = await this.list({ ...query, limit });

    const groups: ArtifactGrouping[] = [];
    const byKey = new Map<string, ArtifactGrouping>();
    for (const row of rows) {
      // NUL rather than a printable separator: `app` cannot contain one and a
      // tag cannot either, so two different pairs can never collide into one
      // key the way `my-app:1.2` and `my:app:1.2` would.
      const key = `${row.app}\u0000${row.tag}`;
      let group = byKey.get(key);
      if (!group) {
        // The first row of a group is the newest of its variants, since the
        // rows arrive newest first. That is what makes `pushedAt` and
        // `commitSha` below the newest variant's without a second pass.
        group = {
          app: row.app,
          tag: row.tag,
          pushedAt: row.updatedAt,
          commitSha: row.commitSha,
          variants: [],
        };
        byKey.set(key, group);
        groups.push(group);
      }
      group.variants.push(row);
    }

    for (const group of groups) {
      // ⚠️ `(runtime, format)`, not `runtime` alone. Two variants sharing a
      // runtime - a node tarball and a node image of one tag - both return 0
      // from a runtime-only comparator, which makes the guarantee this sort
      // exists for ("a group does not reshuffle between two reads that pushed
      // nothing") false. It also decides what `AppArtifactsRow` shows, since
      // that takes `variants[0]` for the digest: without the second key,
      // whether the row shows a tarball digest or an index digest is a coin
      // flip.
      group.variants.sort(
        (a, b) =>
          a.runtime.localeCompare(b.runtime) ||
          a.format.localeCompare(b.format),
      );
    }

    return { groups, truncated: rows.length >= limit };
  }

  /**
   * One artifact by its whole key.
   */
  public async findOne(key: ArtifactKey): Promise<Artifact | undefined> {
    return this.rows.findOne({
      where: {
        projectId: { eq: key.projectId },
        app: { eq: this.normalizeApp(key.app) },
        tag: { eq: key.tag },
        runtime: { eq: key.runtime },
        // ⚠️ Omitted rather than defaulted when the caller names no format:
        // `(app, tag, node)` genuinely identifies two rows now, and answering
        // with whichever came back first is how a caller asking about the
        // image gets told about the tarball. A caller that means one says so.
        ...(key.format ? { format: { eq: key.format } } : {}),
      },
    });
  }

  /**
   * One artifact by its id, scoped to the project that may read it.
   *
   * ⚠️ The `projectId` filter is the cross-project guard, not decoration: an
   * artifact id is a uuid a caller supplies, and without the filter a member of
   * one project could name another project's build and the gate on the path
   * param would already have passed.
   */
  public async findById(
    projectId: number,
    id: string,
  ): Promise<Artifact | undefined> {
    return this.rows.findOne({
      where: { projectId: { eq: projectId }, id: { eq: id } },
    });
  }

  /**
   * Drop an artifact and the bytes behind it.
   *
   * The row goes first, for the reason `FolioAttachmentService.delete` writes down:
   * the reverse order leaves, on a failure in between, a row that resolves to
   * nothing. Losing the bytes and keeping nothing is the better half.
   */
  public async delete(artifact: Artifact): Promise<void> {
    await this.rows.deleteById(artifact.id);
    await this.assetCache.remove(
      ArtifactService.BUCKET,
      artifact.sha256,
      artifact.projectId,
    );
    await this.dropSchemaUnlessDeployed(artifact);
    if (artifact.fileId) {
      await this.files.deleteFile(artifact.fileId);
    }
  }

  /**
   * Lowercase hex sha256 of the whole artifact.
   *
   * `crypto.subtle`, not `node:crypto`: this runs on workerd in production and
   * there is no streaming digest there anyway - the bytes are already in hand
   * because `z.file()` materialised them.
   */
  protected async digest(bytes: Uint8Array): Promise<string> {
    const hash = await crypto.subtle.digest(
      "SHA-256",
      bytes as unknown as ArrayBuffer,
    );
    return Array.from(new Uint8Array(hash))
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
  }

  /**
   * An app name, normalised the way `SigilController` normalises one.
   *
   * Lowercased before testing rather than refused, because `Lore-Staging` and
   * `lore-staging` are not a difference an operator means - and because the
   * name has to survive `/:projectSlug/apps/:appName` unescaped.
   */
  protected normalizeApp(app: string): string {
    const normalized = app.trim().toLowerCase();
    if (!normalized || normalized.length > APP_NAME_MAX_LENGTH) {
      throw new BadRequestError(
        `App name must be 1 to ${APP_NAME_MAX_LENGTH} characters.`,
      );
    }
    if (!APP_NAME_PATTERN.test(normalized)) {
      throw new BadRequestError(
        `Invalid app name "${app}": lowercase letters, digits and interior hyphens only.`,
      );
    }
    return normalized;
  }

  /**
   * ⚠️ Trimmed but NOT lowercased. The tag is the join key to `releases.tag`,
   * which CI derives from a git tag byte for byte, so a project that tags
   * `RC1` must not find its artifacts filed under `rc1`.
   */
  protected normalizeTag(tag: string): string {
    const normalized = tag.trim();
    if (!normalized || normalized.length > RELEASE_TAG_MAX_LENGTH) {
      throw new BadRequestError(
        `Tag must be 1 to ${RELEASE_TAG_MAX_LENGTH} characters.`,
      );
    }
    if (!RELEASE_TAG_PATTERN.test(normalized)) {
      throw new BadRequestError(
        `Invalid tag "${tag}": letters, digits and interior '.', '_' or '-' only.`,
      );
    }
    return normalized;
  }

  /**
   * The `$storage` the bytes live in.
   *
   * Static so `ArtifactController` can name it from a field initializer, the
   * same way `FolioAttachmentService.BUCKET` is read by `FolioAttachmentController`.
   */
  public static readonly BUCKET = "artifacts";

  /**
   * The one tag whose bytes may change.
   *
   * A literal rather than a project setting: a mutable tag is a promise the
   * whole toolchain has to agree on, and one that varied per project would
   * mean a CLI could not tell whether `--force` was needed without asking.
   */
  public static readonly MUTABLE_TAG = "latest";

  /**
   * The two formats an artifact row records in `artifacts.format`: `archive`
   * (bytes Lore holds) and `image` (a reference only). Named here so a query
   * filter cannot be a typo.
   */
  public static readonly ARCHIVE = "archive";
  public static readonly IMAGE = "image";

  /**
   * The one runtime an image can never be.
   *
   * A Worker does not run in a container. Stated as a constant rather than
   * inline because it is a claim about the world, not a string.
   */
  public static readonly CONTAINERLESS_RUNTIME = "workerd";

  /**
   * How many artifacts a listing hands back when the caller names no bound.
   */
  protected static readonly DEFAULT_LIMIT = 200;
}

export interface ArtifactKey {
  projectId: number;
  app: string;
  tag: string;
  runtime: string;
  /**
   * Narrow to one format. Optional, because a caller that does not care about
   * the distinction should not have to state one - but a `(app, tag, node)`
   * that matches both a tarball and an image is genuinely ambiguous, and this
   * is how a caller says which it meant.
   */
  format?: string;
}

/**
 * One `(app, tag)` and its variants, as the service builds it. The wire shape
 * is `artifactGroupSchema`; this carries whole rows, because the controller is
 * what decides which columns leave the server.
 */
export interface ArtifactGrouping {
  app: string;
  tag: string;
  pushedAt: string;
  commitSha?: string;
  variants: Artifact[];
}

export interface ArtifactListing {
  groups: ArtifactGrouping[];
  truncated: boolean;
}

export interface ArtifactQuery {
  projectId: number;
  app?: string;
  tag?: string;
  limit?: number;
  offset?: number;
}

export interface ArtifactPushInput {
  projectId: number;
  app: string;
  tag: string;
  commitSha?: string;
  /**
   * Tracked changes in the working tree the build was pushed from (#E154).
   */
  dirty?: boolean;
  /**
   * Move a pinned tag onto new bytes. Ignored for `latest`, which moves
   * anyway, and it is not an error to pass it there: a CI job that always
   * passes it should not have to know which tag it is pushing.
   */
  force?: boolean;
  file: FileLike;
  /**
   * Who pushed it (#Q4541): recorded as the stored file's creator, which the
   * admin Storage page shows under "Uploaded by". Absent for a server-side
   * push.
   */
  user?: UserAccountToken;
  /**
   * The build's `manifest.json`, when the pusher sent it (#Q2681). Absent, it
   * is read out of the archive. Present, it is trusted for the row and
   * re-checked against the archive at deploy.
   */
  manifest?: ArtifactManifest;
  /**
   * The asset list the pusher's CLI computed (#Q3381), JSON. Optional: an
   * older CLI sends none, and the first deploy computes the list instead.
   */
  assets?: FileLike;
  /**
   * The newest Drizzle snapshot per dialect (#Q3542), JSON, as
   * {@link ArtifactSchemaStore} reads it. Optional: an older CLI, or a build
   * with no migrations, sends none.
   */
  schema?: FileLike;
}

export interface ArtifactImagePushInput {
  projectId: number;
  app: string;
  tag: string;
  /**
   * The pullable string, exactly as it should be rendered back.
   *
   * ⚠️ Its docker tag is allowed to differ from `tag`. A project that tags
   * `v0.30.0` in ghcr and `0.30.0` in Lore is doing nothing wrong, and the
   * reference is rendered verbatim so the difference is visible rather than
   * hidden. That is a different class of thing from `(image, workerd)`, which
   * is impossible rather than unusual.
   */
  reference: string;
  commitSha?: string;
  force?: boolean;
  /**
   * What the pusher believes it pushed, checked against what the registry
   * reports.
   *
   * Optional, and `release.yml` sends none: with the record step at the end
   * of the job, a `--metadata-file` value from minutes earlier would have to
   * travel through `$GITHUB_ENV` to guard against a re-tag that cannot happen
   * inside one job. Somebody else's CI may want it, and an unexercised branch
   * is worse than an unused field.
   */
  digest?: string;
}

export interface ArtifactPushResult {
  artifact: Artifact;
  /**
   * False when the push resolved to bytes already held, which is what lets the
   * CLI say "already pushed" instead of claiming an upload that never
   * happened.
   */
  stored: boolean;
}
