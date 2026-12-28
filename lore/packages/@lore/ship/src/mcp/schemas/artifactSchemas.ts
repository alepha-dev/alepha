import {
  APP_NAME_MAX_LENGTH,
  RELEASE_TAG_MAX_LENGTH,
  projectParamsSchema,
} from "@lore/core/schemas";
import { z } from "alepha";

import { artifactGroupSchema } from "../../api/schemas/artifactGroupSchema.ts";
import { artifactResourceSchema } from "../../api/schemas/artifactResourceSchema.ts";

/**
 * The bounds are imported rather than restated: the server enforces them on the
 * way in, and a description promising more than the handler accepts costs the
 * caller a 400 it cannot see coming.
 */
const appParam = z
  .string()
  .min(1)
  .max(APP_NAME_MAX_LENGTH)
  .describe(
    "The app the build came from, as a slug: lowercase letters, digits and interior hyphens. Matches an enrolled app's name when the project has one, but an artifact does not require a sigil.",
  );

const tagParam = z
  .string()
  .min(1)
  .max(RELEASE_TAG_MAX_LENGTH)
  .describe(
    "The version the build is named by. CASE-SENSITIVE, because it is the join key to a release's tag and CI derives both from a git tag byte for byte: `RC1` and `rc1` are different tags.",
  );

const runtimeParam = z
  .string()
  .min(1)
  .max(32)
  .describe(
    "Narrow to the builds that carry this runtime: `node`, `bun`, `workerd` or `static`, matched against every slice of an archive. Omit to get every runtime under this tag, which is usually what you want - a tag names one release, and its variants are the same release built twice.",
  )
  .optional();

const formatParam = z
  .string()
  .min(1)
  .max(16)
  .describe(
    "Narrow to one KIND of build: `archive` for a packed tarball Lore stores, `image` for a container image Lore records the reference of and holds no bytes for. A tag may carry both of one runtime - Lore's own `node` build is packed AND published to ghcr - so `runtime` alone no longer names a single variant. Omit to get both, which is usually what you want. Only an `archive` can be deployed.",
  )
  .optional();

// -----------------------------------------------------------------------------
// artifact_list
// -----------------------------------------------------------------------------

export const artifactListParamsSchema = projectParamsSchema.extend({
  app: appParam.optional(),
  tag: tagParam
    .describe(
      "Narrow to one tag. This is how you check whether a release's builds exist: the join is tag equality, so a release `0.28.0` and an artifact tagged `0.28.0` are the same fact stated twice.",
    )
    .optional(),
  limit: z
    .integer()
    .min(1)
    .max(500)
    .describe(
      "How many ROWS to read before grouping, not how many entries come back: a tag with a node build and a workerd build is two rows and one entry. Defaults to 200.",
    )
    .optional(),
});

export const artifactListResultSchema = z.object({
  artifacts: z.array(artifactGroupSchema),
  truncated: z
    .boolean()
    .describe(
      "True when the row cap was reached, so more artifacts exist than are listed. Narrow with `app` or `tag`; there is no page 2, because paging over rows would split one tag's variants across two pages and each page would then claim to be the whole release.",
    ),
});

// -----------------------------------------------------------------------------
// artifact_get
// -----------------------------------------------------------------------------

export const artifactGetParamsSchema = projectParamsSchema.extend({
  app: appParam,
  tag: tagParam,
  runtime: runtimeParam,
  format: formatParam,
  manifest: z
    .boolean()
    .describe(
      "Include each variant's manifest: what an archive needs (resources, crons, secret and variable NAMES, never a value), or an image's OCI index. Around 3 KB a variant, so leave it off unless you mean to read it. Absent from a variant means unknown, never that it declares nothing.",
    )
    .optional(),
});

export const artifactGetResultSchema = z.object({
  artifact: artifactGroupSchema,
});

// -----------------------------------------------------------------------------
// artifact_delete
// -----------------------------------------------------------------------------

export const artifactDeleteParamsSchema = projectParamsSchema.extend({
  app: appParam,
  tag: tagParam,
  runtime: runtimeParam.describe(
    "Delete only the builds that carry this runtime: `node`, `bun`, `workerd` or `static`, matched against every slice of an archive. Omit to delete every runtime under this tag.",
  ),
  format: formatParam.describe(
    "Delete only one KIND of build: `archive` for a packed tarball, `image` for a recorded container image, whose registry is left alone. Omit to delete both.",
  ),
  confirm: z
    .boolean()
    .describe(
      "Confirms the delete: without it nothing goes, and the refusal lists the builds that would. Pass it only when the person asked for that very delete.",
    )
    .optional(),
});

export const artifactDeleteResultSchema = z.object({
  ok: z.boolean(),
  app: z.string(),
  tag: z.string(),
  deleted: z.array(
    artifactResourceSchema
      .pick({
        runtimes: true,
        format: true,
        sha256: true,
        size: true,
        commitSha: true,
      })
      .extend({ pushedAt: z.string() }),
  ),
  warnings: z
    .array(z.string())
    .describe("What the delete costs beyond the builds. Say it to the person."),
});
