import { JobKeyService } from "@lore/core/api";
import { ProjectTools } from "@lore/core/mcp";
import { $inject } from "alepha";
import { $tool } from "alepha/mcp";
import { BadRequestError, ForbiddenError, NotFoundError } from "alepha/server";

import { ArtifactController } from "../../api/controllers/ArtifactController.ts";
import type { ArtifactDetail } from "../../api/schemas/artifactDetailSchema.ts";
import type { ArtifactResource } from "../../api/schemas/artifactResourceSchema.ts";
import {
  artifactDeleteParamsSchema,
  artifactDeleteResultSchema,
  artifactGetParamsSchema,
  artifactGetResultSchema,
  artifactListParamsSchema,
  artifactListResultSchema,
} from "../schemas/artifactSchemas.ts";

/**
 * MCP tools for artifacts - what CI has built and kept.
 *
 * They answer two questions an agent otherwise needs a browser for: what has
 * this project shipped, and is the tag I am about to write down real. The
 * second matters more than it looks: a release and its builds are joined by
 * TAG EQUALITY, with no join table and no foreign key, so a typo does not fail
 * anywhere - it just produces a release that will never show a build, forever.
 *
 * ## ⚠️ One write, `artifact_delete`, and there is no `artifact_push`
 *
 * A build pushed by mistake blocks its tag, which is write-once, so removing
 * one is worth a tool (#Q6452). It needs `artifact:delete` and `confirm`, and
 * an agent job is refused it: see {@link refuseJobKey}.
 *
 * Pushing is CI's job and the credential for it lives in CI. A tool that
 * uploaded a tarball out of an agent session would be a surface with no
 * caller, and one holding a project-wide credential at that. `lore artifacts
 * push` is the way in.
 *
 * ## ⚠️ No tool here ever returns the body
 *
 * An MCP response is a token budget and an artifact is a multi-megabyte
 * tarball. These return metadata and a digest; the bytes come back through an
 * authenticated download, to a machine that is going to deploy them.
 */
export class ArtifactTools {
  protected readonly artifacts = $inject(ArtifactController);
  protected readonly projects = $inject(ProjectTools);
  protected readonly keys = $inject(JobKeyService);

  artifact_list = $tool({
    title: "List artifacts",
    description:
      'What a project has built, newest push first, with every variant of a tag folded into ONE entry - `1.2.3` names one release that may carry a node build, a workerd build and a container image, and they are variants rather than three releases. A variant is identified by `runtime` AND `format` (`archive` or `image`), and `runtimes` lists every slice an archive carries (`node` + `workerd` in one build); an image carries a `reference` to `docker pull` and no bytes at all, and `size` may be absent on one. Narrow with `app` for one application, or with `tag` to answer "does a build for this release exist", which is the join a release page makes. `pushedAt` is when the bytes landed, not when the tag first appeared: `latest` is replaced in place, so its creation date would be misleading and is not what is returned. The tarball itself is never included.',
    annotations: { readOnlyHint: true, idempotentHint: true },
    schema: {
      params: artifactListParamsSchema,
      result: artifactListResultSchema,
    },
    handler: async ({ params }) => {
      const projectId = await this.projects.resolveProjectId(
        params.project,
        params.project_name,
      );

      const res = await this.artifacts.listArtifacts({
        params: { projectId },
        query: { app: params.app, tag: params.tag, limit: params.limit },
      });

      return { artifacts: res.groups, truncated: res.truncated };
    },
  });

  artifact_get = $tool({
    title: "Get an artifact",
    description:
      "One tag's builds: their runtimes, formats, sizes, sha256 digests and the commit each was built from when CI named one, and with `manifest: true` what each one declares. Reach for it to confirm a build exists before referencing its tag, or to read the digest a deploy should pin - a tag can be moved by whoever pushes next (`latest` always, any other tag under `--force`), and a digest cannot. `runtime` and `format` each narrow, and it takes BOTH to name a single variant: a tag may carry a `node` archive and a `node` image at once. Omit both for every variant, which is usually the useful answer. An `image` variant carries a `reference` to pull and no bytes; only an `archive` can be deployed. `size` is absent on a variant whose size is not known, which is normal for an image. 404 when this project has no such tag for this app, which is a normal state rather than an error: an artifact with no release and a release with no artifact are both ordinary.",
    annotations: { readOnlyHint: true, idempotentHint: true },
    schema: {
      params: artifactGetParamsSchema,
      result: artifactGetResultSchema,
    },
    handler: async ({ params }) => {
      const projectId = await this.projects.resolveProjectId(
        params.project,
        params.project_name,
      );

      // The listing already groups, so `get` is a narrowed list rather than a
      // second read shape. One endpoint, one grouping, one place it can be
      // wrong.
      const res = await this.artifacts.listArtifacts({
        params: { projectId },
        query: { app: params.app, tag: params.tag },
      });

      const [listed] = res.groups;
      if (!listed) {
        throw new NotFoundError(
          `No artifact tagged "${params.tag}" for app "${params.app}" in this project.`,
        );
      }

      // Only when asked: a manifest is 3 KB of a model's context per variant.
      const group = params.manifest
        ? {
            ...listed,
            variants: (
              await this.artifacts.getArtifact({
                params: { projectId, app: params.app, tag: params.tag },
              })
            ).variants,
          }
        : listed;

      if (!params.runtime && !params.format) {
        return { artifact: group };
      }

      return { artifact: { ...group, variants: this.narrow(group, params) } };
    },
  });

  artifact_delete = $tool({
    title: "Delete an artifact",
    description:
      "⚠️ Delete one tag's builds from the project's registry, with their stored bytes. It cannot be undone; the deploy history keeps its records. Without `runtime` or `format`, EVERY build of the tag goes; each narrows, and it takes both to name a single variant. Refused without `confirm: true`, and the refusal lists the builds that would go, with a warning when the tag is `latest` (deploys that name no tag fail until the next push) or when a deployed copy runs one (a redeploy or a rollback of it has nothing to deploy). So call it without `confirm` first and show the person that list; pass `confirm` only when the person asked for that very delete. It frees a version tag, which is otherwise write-once, for a new push. Needs `artifact:delete`. An agent job cannot call it; a chat bot can, as its member.",
    annotations: { readOnlyHint: false, destructiveHint: true },
    schema: {
      params: artifactDeleteParamsSchema,
      result: artifactDeleteResultSchema,
    },
    handler: async ({ params }) => {
      await this.refuseJobKey();
      const projectId = await this.projects.resolveProjectId(
        params.project,
        params.project_name,
      );

      // The detail and not the listing: it also answers what each copy of the
      // app runs. It throws the 404 of a tag this project does not have.
      const detail = await this.artifacts.getArtifact({
        params: { projectId, app: params.app, tag: params.tag },
      });
      const variants = this.narrow(detail, params);
      const warnings = this.deleteWarnings(detail, variants);

      if (!params.confirm) {
        throw new BadRequestError(
          [
            `Nothing was deleted. This would delete ${variants.length} build(s) of ${detail.app}@${detail.tag}, for good:`,
            ...variants.map((variant) => `- ${this.describe(variant)}`),
            ...warnings.map((warning) => `⚠️ ${warning}`),
            "Pass `confirm: true` only when the person asked for that very delete.",
          ].join("\n"),
        );
      }

      for (const variant of variants) {
        await this.artifacts.deleteArtifact({
          params: { projectId, artifactId: variant.id },
        });
      }

      return {
        ok: true,
        app: detail.app,
        tag: detail.tag,
        deleted: variants.map((variant) => ({
          runtimes: variant.runtimes,
          format: variant.format,
          sha256: variant.sha256,
          size: variant.size,
          commitSha: variant.commitSha,
          pushedAt: variant.updatedAt,
        })),
        warnings,
      };
    },
  });

  /**
   * An agent job never deletes a build (#Q6452), except from a chat: its key
   * carries its member's whole rank, nobody is there to read what would go,
   * and `confirm` would be the job's own word. A chat bot's call is held on
   * the member's confirmation card (`destructiveHint`).
   *
   * A run key is a job's too, and is refused here in the same words; its
   * scope holds no `artifact:delete` either (`RunKeyService.PERMISSIONS`),
   * which is what refuses it on the API.
   */
  protected async refuseJobKey(): Promise<void> {
    const key = await this.keys.current();
    if (!key || this.keys.isChatCall(key)) return;
    throw new ForbiddenError(
      "An agent job cannot delete a build: a member does it",
    );
  }

  /**
   * The variants of a tag that carry `runtime` and are of `format`, each
   * optional. Never empty: a filter matching nothing is a 404.
   */
  protected narrow<T extends ArtifactResource>(
    group: { variants: T[] },
    asked: { app: string; tag: string; runtime?: string; format?: string },
  ): T[] {
    const variants = group.variants.filter(
      (variant) =>
        // Any slice, not the primary: a `node,workerd` archive is the
        // workerd build of this tag too (#Q2462).
        (!asked.runtime || variant.runtimes.includes(asked.runtime)) &&
        (!asked.format || variant.format === asked.format),
    );
    if (variants.length === 0) {
      // Naming what DOES exist, because the answer to "1.2.3 has no workerd
      // build" is almost always "it was built for something else", and a
      // bare 404 makes that a second round trip.
      //
      // ⚠️ Both axes, on both sides of the sentence. A `runtime`-only list
      // reads "It has: node, node" for a tag carrying a node tarball and a
      // node image, which tells the reader nothing and looks like a bug.
      const wanted = [asked.runtime, asked.format].filter(Boolean).join(" ");
      throw new NotFoundError(
        `"${asked.tag}" has no ${wanted} build of "${asked.app}". It has: ${group.variants
          .map((variant) => `${variant.runtimes.join("+")} ${variant.format}`)
          .join(", ")}.`,
      );
    }
    return variants;
  }

  /**
   * What deleting `variants` costs beyond the builds, the two cases the
   * Artifacts page's confirm names (`useDeleteArtifact`).
   *
   * ⚠️ A copy counts by its TAG, as on the page, since a rollback looks the
   * build up by tag even when `--force` moved it onto other bytes. It is left
   * out only when the very build it runs is a variant that stays.
   */
  protected deleteWarnings(
    detail: ArtifactDetail,
    variants: ArtifactResource[],
  ): string[] {
    const going = new Set(variants.map((variant) => variant.sha256));
    const kept = new Set(
      detail.variants
        .map((variant) => variant.sha256)
        .filter((sha256) => !going.has(sha256)),
    );
    const running = detail.copies
      .filter(
        ({ deployed }) =>
          deployed?.tag === detail.tag && !kept.has(deployed.sha256),
      )
      .map((copy) => `${detail.app}/${copy.env}`);

    return [
      ...(running.length > 0
        ? [
            `This tag is running on ${running.join(", ")}: a redeploy or a rollback that needs this build will have nothing to deploy.`,
          ]
        : []),
      ...(detail.tag === "latest"
        ? [
            "Deploys that name no tag use latest, and fail until it is pushed again.",
          ]
        : []),
    ];
  }

  /**
   * One build, in the line a refusal lists it by.
   */
  protected describe(variant: ArtifactResource): string {
    return [
      `${variant.runtimes.join("+")} ${variant.format}`,
      variant.size === undefined ? "size unknown" : `${variant.size} bytes`,
      variant.commitSha ? `commit ${variant.commitSha}` : "no commit",
      `pushed ${variant.updatedAt}`,
    ].join(", ");
  }
}
