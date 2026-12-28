import type { ArtifactController } from "@lore/ship/api";
import { $inject, AlephaError, z } from "alepha";
import { $command, UsageError } from "alepha/command";
import { $logger } from "alepha/logger";
import { $client } from "alepha/server/links";

import { $projectFlag } from "../schemas/projectFlag.ts";
import { GitContextService } from "../services/GitContextService.ts";
import { LoreArtifactPusher } from "../services/LoreArtifactPusher.ts";
import { LoreClientService } from "../services/LoreClientService.ts";
import { LoreOutput } from "../services/LoreOutput.ts";
import { LoreProjectResolver } from "../services/LoreProjectResolver.ts";

/**
 * `lore artifacts push` - store what CI just built.
 *
 * ```bash
 * alepha build
 * export LORE_API_KEY=...
 * lore artifacts push --tag 1.2.3 --project alepha
 * ```
 *
 * The push itself is {@link LoreArtifactPusher}, which `lore deploy` and the
 * infra adapter call too: one packing and one upload for every caller.
 *
 * ## It packs for you, and that is not a convenience
 *
 * `alepha pack` stays, for anyone who wants the file. But requiring it as a
 * separate step means the tarball on disk and the build in `dist/` can differ,
 * and the push would happily ship the older one - a stale artifact that
 * deploys cleanly and runs the wrong code. Packing here makes that
 * unrepresentable.
 *
 * ## ⚠️ There is no `--runtime`, and there must never be one
 *
 * The runtime is read by Lore from the artifact's own `dist/manifest.json`. A
 * flag would eventually disagree with the manifest, and the manifest is the
 * artifact's own claim about itself. It is also why nothing here parses the
 * filename.
 *
 * ## Failing loudly is the design
 *
 * A push that cannot happen exits non-zero, matching `lore quality
 * push`. The safety is where the command runs rather than in a flag: the push
 * step is `continue-on-error` and gates no deploy, so a red push is a warning
 * annotation rather than a blocked release.
 */
export class ArtifactCommand {
  protected readonly log = $logger();
  protected readonly client = $inject(LoreClientService);
  protected readonly projects = $inject(LoreProjectResolver);
  protected readonly git = $inject(GitContextService);
  protected readonly pusher = $inject(LoreArtifactPusher);

  /**
   * ⚠️ Declared after `client`, and it has to be: a field initializer reading
   * another field sees `undefined` if that field is declared below it.
   *
   * `import type` above, so nothing of Lore's server graph is registered,
   * loaded or bundled - the same arrangement `QualityCommand` documents. What
   * it buys is that {@link pushImage}'s body is checked against the endpoint
   * that will answer it, with no hand-maintained wire contract to drift.
   */
  protected readonly api = $client<ArtifactController>(this.client.scope());
  protected readonly render = $inject(LoreOutput);

  /**
   * The tag a push carries when nobody names one.
   *
   * `latest` and not the version in `package.json`: `latest` is the mutable
   * tag, so the default push is the one that replaces rather than the one that
   * pins. A version pushed by accident is write-once and needs `--force` to
   * take back.
   */
  protected static readonly DEFAULT_TAG = "latest";

  public readonly push = $command({
    name: "push",
    description: "Pack the current build and push it to a Lore project",
    use: [
      $projectFlag(
        "Lore project slug, overriding LORE_PROJECT for this invocation",
      ),
    ],
    flags: z.object({
      app: z
        .text({
          description:
            "Name the artifact is filed under. Defaults to the slugified `name` from package.json.",
        })
        .optional(),
      tag: z
        .text({
          aliases: ["t"],
          description:
            "Version this build is named by. Defaults to `latest`, the one tag that may be replaced.",
        })
        .optional(),
      force: z
        .boolean()
        .describe(
          "Move a tag that already holds different bytes. Only ever needed for a pinned tag, and only for 'tagged the wrong commit'.",
        )
        .optional(),
    }),
    handler: async ({ flags, root, run }) => {
      await this.pusher.push({
        root,
        project: this.client.resolveProject(flags.project),
        app: await this.projects.resolveApp(flags.app, root),
        tag: flags.tag ?? ArtifactCommand.DEFAULT_TAG,
        force: flags.force,
        run,
      });
    },
  });

  /**
   * `lore artifacts push-image` - record a container image CI just pushed.
   *
   * ```bash
   * docker buildx build --push -t ghcr.io/alepha-dev/lore:0.30.0 dist
   * export LORE_API_KEY=...
   * lore artifacts push-image --tag 0.30.0 --image ghcr.io/alepha-dev/lore:0.30.0
   * ```
   *
   * ## ⚠️ A sibling verb, not a mode of `push`
   *
   * `push` packs the workspace, and its own doc says that is deliberate rather
   * than a convenience. A reference push shares none of that machinery and
   * none of its failure modes: nothing is packed, nothing is uploaded, and the
   * expensive part is four bounded calls Lore makes to a registry. Folding the
   * two together would put two unrelated failure surfaces behind one verb.
   *
   * Not through {@link ArtifactUploader} either. That exists because
   * `HttpClient` cannot stream a multipart body without materialising the
   * whole tarball, so it hand-composes a pull-driven `ReadableStream`. None of
   * that applies to a few hundred bytes of JSON.
   *
   * ## ⚠️ No `--runtime`, and no `--arch` either
   *
   * The same rule `push` carries, now covering two fields. The runtime is read
   * by Lore from the image's own `dev.alepha.runtime` label, and the platforms
   * are inside its index. Neither is the caller's to assert.
   *
   * There is no branch here that rejects them: `CliProvider` throws
   * `Unknown flag` on anything it was not given, so "rejects them by not
   * having them" is enforced by the framework rather than by code that could
   * be deleted.
   */
  public readonly pushImage = $command({
    name: "push-image",
    description: "Record a container image CI pushed, by reference",
    use: [
      $projectFlag(
        "Lore project slug, overriding LORE_PROJECT for this invocation",
      ),
    ],
    flags: z.object({
      app: z
        .text({
          description:
            "Name the artifact is filed under. Defaults to the slugified `name` from package.json.",
        })
        .optional(),
      tag: z
        .text({
          aliases: ["t"],
          description:
            "Version this image is named by. Defaults to `latest`, the one tag that may be replaced.",
        })
        .optional(),
      image: z
        .text({
          aliases: ["i"],
          description:
            "The pullable reference, e.g. ghcr.io/alepha-dev/lore:0.30.0. A public ghcr.io image is read anonymously; a private one, on ghcr.io or any other registry, once the project holds its credential for that host (`lore registry add`).",
        })
        .optional(),
      digest: z
        .text({
          description:
            "The index digest this push believes it pushed. Refused if the registry reports a different one.",
        })
        .optional(),
      force: z
        .boolean()
        .describe(
          "Move a tag that already names a different image. Only ever needed for a pinned tag.",
        )
        .optional(),
    }),
    handler: async ({ flags, root }) => {
      const project = this.client.resolveProject(flags.project);
      const app = await this.projects.resolveApp(flags.app, root);
      const tag = flags.tag ?? ArtifactCommand.DEFAULT_TAG;

      // ⚠️ Refused here rather than sent as an empty string. The endpoint
      // would answer 400 either way, but a CI log saying which FLAG is
      // missing is the difference between a one-line fix and reading a
      // request body.
      const reference = flags.image;
      if (!reference) {
        throw new AlephaError(
          "No image named. Pass --image <reference> (or -i), for example `--image ghcr.io/alepha-dev/lore:0.30.0`.",
        );
      }

      const [projectId, git] = await Promise.all([
        this.projects.resolve(project),
        this.git.resolve(root),
      ]);

      // ⚠️ `$client` answers the response BODY, not an envelope: there is no
      // `.data` here, unlike a `.fetch()` call inside the app's own specs.
      const result = await this.api.pushImage({
        params: { projectId },
        body: {
          app,
          tag,
          reference,
          commitSha: git.commitSha,
          force: flags.force,
          digest: flags.digest,
        },
      });

      const { artifact } = result;
      this.log.info(
        result.stored
          ? `Recorded ${artifact.app} ${artifact.tag} (${artifact.runtime}, image) in ${project}`
          : `${artifact.app} ${artifact.tag} (${artifact.runtime}, image) was already recorded in ${project}`,
        { reference: artifact.reference, sha256: artifact.sha256 },
      );
      this.log.info(`sha256: ${artifact.sha256}`);

      await this.pusher.publishOutput(artifact.sha256);
    },
  });

  public readonly list = $command({
    name: "list",
    description:
      "What a project has built, newest push first, one line per tag. Never the bytes",
    use: [$projectFlag()],
    flags: z.object({
      app: z.text({ description: "Only this app." }).optional(),
      tag: z.text({ description: "Only this tag." }).optional(),
      limit: z.integer().min(1).describe("How many tags.").optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ flags, print }) => {
      const { projectId } = await this.projects.named(flags.project);

      const result = await this.api.listArtifacts({
        params: { projectId },
        query: { app: flags.app, tag: flags.tag, limit: flags.limit },
      });

      if (flags.output === "json") {
        this.render.json(print, result);
        return;
      }

      this.render.list(
        print,
        result.groups.map((group) => ({
          handle: `${group.app}@${group.tag}`,
          title: group.variants
            .map((v) => `${v.runtimes.join("+")} ${v.format}`)
            .join(", "),
          fields: [group.pushedAt],
        })),
        undefined,
        "No artifacts.",
      );
      if (result.truncated) {
        print("There are more: narrow with --app or --tag, or raise --limit.");
      }
    },
  });

  public readonly get = $command({
    name: "get",
    description:
      "One tag's builds: runtimes, formats, sizes, digests and commits",
    use: [$projectFlag()],
    flags: z.object({
      app: z.text({ description: "Which app." }),
      tag: z.text({ aliases: ["t"], description: "Which tag." }),
      runtime: z
        .text({ description: "Only the builds carrying this runtime." })
        .optional(),
      format: z
        .enum(["archive", "image"])
        .describe("Only this format.")
        .optional(),
      manifest: z
        .boolean()
        .describe("Include each build's manifest.")
        .optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ flags, print }) => {
      const { projectId } = await this.projects.named(flags.project);

      const { groups } = await this.api.listArtifacts({
        params: { projectId },
        query: { app: flags.app, tag: flags.tag },
      });
      const [listed] = groups;
      // The listing answers a missing tag with no group and the action below
      // with a 404, so it is read second, and only when it was asked for.
      const group =
        listed && flags.manifest
          ? await this.api.getArtifact({
              params: { projectId, app: flags.app, tag: flags.tag },
            })
          : listed;
      if (!group) {
        throw new UsageError(
          `No artifact tagged "${flags.tag}" for app "${flags.app}" in this project.`,
        );
      }

      const variants = this.narrow(group.variants, flags, {
        app: flags.app,
        tag: flags.tag,
      });

      if (flags.output === "json") {
        this.render.json(print, { ...group, variants });
        return;
      }

      this.render.entity(print, {
        fields: [
          ["App", group.app],
          ["Tag", group.tag],
          ["Pushed", group.pushedAt],
        ],
        sections: [
          {
            title: "Variants",
            lines: variants.map((v) =>
              [
                v.runtimes.join("+"),
                v.format,
                v.sha256,
                v.size === undefined ? undefined : `${v.size} bytes`,
                v.reference,
              ]
                .filter(Boolean)
                .join("  "),
            ),
          },
          ...(flags.manifest
            ? variants.map((v) => ({
                title: `Manifest (${v.runtimes.join("+")} ${v.format})`,
                lines: JSON.stringify(v.manifest ?? null, null, 2).split("\n"),
              }))
            : []),
        ],
      });
    },
  });

  /**
   * `lore artifacts delete <app> <tag> --confirm <app>@<tag>` (#Q6452): a
   * build pushed by mistake leaves the registry, which frees its tag.
   *
   * ⚠️ No `--yes`: the delete is irreversible, so the build is typed twice, as
   * for `lore project delete`. What goes is printed first, and what it costs
   * beyond the build, whether the confirmation matches or not.
   */
  public readonly delete = $command({
    name: "delete",
    description:
      "Delete one tag's builds, with their stored bytes. Prints what goes first; needs --confirm <app>@<tag>",
    use: [$projectFlag()],
    args: z.tuple([
      z.text({ title: "app", description: "Which app." }),
      z.text({ title: "tag", description: "Which tag." }),
    ]),
    flags: z.object({
      runtime: z
        .text({ description: "Only the builds carrying this runtime." })
        .optional(),
      format: z
        .enum(["archive", "image"])
        .describe("Only this format.")
        .optional(),
      confirm: z
        .text({
          description:
            "The build again, as <app>@<tag>. Required: this cannot be undone.",
        })
        .optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print }) => {
      const [app, tag] = args;
      const { projectId } = await this.projects.named(flags.project);

      // The detail and not the listing: it also answers what each copy of the
      // app runs. It throws the 404 of a tag this project does not have.
      const detail = await this.api.getArtifact({
        params: { projectId, app, tag },
      });
      const variants = this.narrow(detail.variants, flags, { app, tag });
      const warnings = this.deleteWarnings(detail, variants);
      const expected = `${detail.app}@${detail.tag}`;
      const confirmed = flags.confirm === expected;

      if (!confirmed || flags.output !== "json") {
        print(
          `Deleting ${expected} takes ${variants.length === 1 ? "this build" : `these ${variants.length} builds`}:`,
        );
        for (const v of variants) {
          print(
            `  ${[
              `${v.runtimes.join("+")} ${v.format}`,
              v.size === undefined ? "size unknown" : `${v.size} bytes`,
              v.commitSha ? `commit ${v.commitSha}` : "no commit",
              `pushed ${v.updatedAt}`,
            ].join("  ")}`,
          );
        }
        for (const warning of warnings) {
          print(`Warning: ${warning}`);
        }
      }
      if (!confirmed) {
        throw new UsageError(
          flags.confirm === undefined
            ? `Deleting a build cannot be undone; nothing was deleted. Pass --confirm ${expected} to delete it.`
            : `--confirm ${flags.confirm} does not match ${expected}; nothing was deleted.`,
        );
      }

      for (const variant of variants) {
        await this.api.deleteArtifact({
          params: { projectId, artifactId: variant.id },
        });
      }

      if (flags.output === "json") {
        this.render.json(print, {
          ok: true,
          app: detail.app,
          tag: detail.tag,
          deleted: variants.map(({ manifest: _, ...variant }) => variant),
          warnings,
        });
        return;
      }
      print(`Deleted ${expected}.`);
    },
  });

  /**
   * The variants carrying `runtime` and of `format`, each optional. Never
   * empty: a filter matching nothing is refused, naming what the tag has.
   */
  protected narrow<T extends { runtimes: string[]; format: string }>(
    all: T[],
    asked: { runtime?: string; format?: string },
    named: { app: string; tag: string },
  ): T[] {
    const variants = all.filter(
      (variant) =>
        (!asked.runtime || variant.runtimes.includes(asked.runtime)) &&
        (!asked.format || variant.format === asked.format),
    );
    if (variants.length === 0) {
      throw new UsageError(
        `"${named.tag}" has no such build of "${named.app}". It has: ${all
          .map((v) => `${v.runtimes.join("+")} ${v.format}`)
          .join(", ")}.`,
      );
    }
    return variants;
  }

  /**
   * What deleting `variants` costs beyond the builds, as `artifact_delete`
   * says it. A copy counts by its tag, which a rollback looks the build up by,
   * unless the very build it runs is a variant that stays.
   */
  protected deleteWarnings(
    detail: {
      app: string;
      tag: string;
      variants: Array<{ sha256: string }>;
      copies: Array<{
        env: string;
        deployed?: { tag: string; sha256: string };
      }>;
    },
    variants: Array<{ sha256: string }>,
  ): string[] {
    const going = new Set(variants.map((v) => v.sha256));
    const kept = new Set(
      detail.variants.map((v) => v.sha256).filter((it) => !going.has(it)),
    );
    const running = detail.copies
      .filter(
        ({ deployed }) =>
          deployed?.tag === detail.tag && !kept.has(deployed.sha256),
      )
      .map((copy) => `${detail.app}/${copy.env}`);
    const warnings: string[] = [];
    if (running.length > 0) {
      warnings.push(
        `this tag is running on ${running.join(", ")}: a redeploy or a rollback that needs this build will have nothing to deploy.`,
      );
    }
    if (detail.tag === ArtifactCommand.DEFAULT_TAG) {
      warnings.push(
        "deploys that name no tag use latest, and fail until it is pushed again.",
      );
    }
    return warnings;
  }

  public readonly artifacts = $command({
    name: "artifacts",
    description: "Builds this project has kept",
    children: [this.push, this.pushImage, this.list, this.get, this.delete],
    handler: async ({ help }) => {
      help();
    },
  });

  /*
    The app name used to be derived here, from `package.json` slugified through
    the packer. It moved to `LoreProjectResolver.resolveApp` with #1811, which
    added `LORE_APP` to the chain: `lore apps deploy` needs the same answer, and
    a second derivation of one name is what let `pack` write one file while
    `BayAdapter` looked for another.
  */
}
