import { projectParamsSchema } from "@lore/core/schemas";
import { z } from "alepha";

/**
 * How every tool in this surface names a release.
 *
 * By TAG, never by number: an agent writes `0.28.0`, not `3`. Same reason the
 * URL is `/alepha/releases/0.28.0`. `number` stays on the entity as the stable
 * internal reference and the sort key; it is simply not how a release is
 * addressed.
 */
const releaseRefSchema = z.object({
  tag: z
    .string()
    .describe(
      "The release's tag, e.g. `0.28.0` (see release_list). This is how a release is named everywhere in this surface.",
    ),
  project: z
    .integer()
    .describe("Project ID. Required if project_name is not provided.")
    .optional(),
  project_name: z
    .string()
    .describe("Project name (case-insensitive). Alternative to `project`.")
    .optional(),
});

const releaseRowSchema = z.object({
  number: z
    .integer()
    .describe("Per-project number. The sort key, not the identity."),
  tag: z.string().optional(),
  title: z.string(),
  description: z.string(),
  targetDate: z
    .datetime()
    .describe("When it is MEANT to ship. An estimate; nothing enforces it.")
    .optional(),
  releasedAt: z
    .datetime()
    .describe("Present means published. Absent while it is open or a draft.")
    .optional(),
  draftAt: z
    .datetime()
    .describe(
      "Present while the release is a DRAFT, planned for later: everything in it is a draft, and nothing in it can be marked ready or accepted until it is opened. Absent on an open or published release.",
    )
    .optional(),
  defaultSince: z
    .datetime()
    .describe(
      "When this release became the project's DEFAULT: where a completed quest that names no release, and inherits none from its epic, lands, and what an epic begun without a release takes. Absent on every other release. At most one release per project has it, and zero is a normal state. Not a state of its own: a default release is open, and a draft opens as it becomes the default. Set it with release_set_default.",
    )
    .optional(),
  dependsOn_tag: z
    .string()
    .describe(
      "The release this one depends on: until it is PUBLISHED, no quest of this release can be accepted. A quest's own release counts before its epic's. Absent: it depends on none, whatever the version numbers say.",
    )
    .optional(),
  dependsOn_releasedAt: z
    .datetime()
    .describe(
      "When the release named by `dependsOn_tag` was published. Absent beside a `dependsOn_tag`: it is still open, and holds this release's quests back.",
    )
    .optional(),
  progress: z.object({
    completed: z.integer(),
    inProgress: z.integer(),
    shelved: z.integer(),
    total: z.integer(),
  }),
  createdAt: z.datetime(),
});

// -----------------------------------------------------------------------------
// release_list
// -----------------------------------------------------------------------------

export const releaseListParamsSchema = projectParamsSchema;

export const releaseListResultSchema = z.object({
  releases: z.array(releaseRowSchema),
});

// -----------------------------------------------------------------------------
// release_get
// -----------------------------------------------------------------------------

export const releaseGetParamsSchema = releaseRefSchema;

export const releaseGetResultSchema = releaseRowSchema.extend({
  epics: z.array(
    z.object({
      number: z.integer(),
      title: z.string(),
      status: z.string(),
      completed: z
        .integer()
        .describe(
          "Counted over the epic's quests THAT ARE IN THIS RELEASE, not its whole quest set: an epic may carry a quest that names another release.",
        ),
      total: z.integer(),
    }),
  ),
  looseQuests: z
    .array(
      z.object({
        shortId: z.integer(),
        title: z.string(),
        area: z.string().optional(),
        priority: z.string(),
        completedAt: z.datetime().optional(),
      }),
    )
    .describe(
      "Attached directly rather than through an epic: the hotfix, the doc pass, the one chore.",
    ),
});

// -----------------------------------------------------------------------------
// release_set_default
// -----------------------------------------------------------------------------

export const releaseSetDefaultParamsSchema = projectParamsSchema.extend({
  tag: z
    .string()
    .describe(
      "The release to point this project's intake at, e.g. `0.28.0` (see release_list). ⚠️ OMIT IT TO CLEAR the default, leaving the project with none - that is a normal, supported state and not a degenerate one. There is deliberately no separate clear tool: this one takes only the release, so a sibling's whole body would be this one with null.",
    )
    .optional(),
});

export const releaseSetDefaultResultSchema = z.object({
  tag: z
    .string()
    .describe(
      "The release that is now the default. ABSENT when the call cleared it and the project now has none.",
    )
    .optional(),
  defaultSince: z
    .datetime()
    .describe(
      "When it became the default. Absent when the default was cleared.",
    )
    .optional(),
});

// -----------------------------------------------------------------------------
// release_create
// -----------------------------------------------------------------------------

export const releaseCreateParamsSchema = projectParamsSchema.extend({
  tag: z
    .string()
    .describe(
      "The release tag, e.g. `0.28.0` or `demo-1`. Unique per project, and the release's identity everywhere: it is the URL segment and the join key to the artifacts CI publishes. Letters, digits and interior dots, underscores or hyphens; case is preserved, so `RC1` stays `RC1`.",
    ),
  title: z
    .string()
    .describe("Display title. Defaults to the tag when omitted.")
    .optional(),
  description: z.string().describe("Release description").optional(),
  targetDate: z
    .datetime()
    .describe(
      "When this release is meant to ship. An estimate: nothing enforces it and no job reads it.",
    )
    .optional(),
  dependsOn_tag: z
    .string()
    .describe(
      "Tag of the release this one depends on, in the same project (see release_list). Until that one is published, quest_accept refuses this release's quests. Opt-in: nothing is inferred from the version numbers.",
    )
    .optional(),
  draft: z
    .boolean()
    .describe(
      "Create it as a draft: it holds only drafts, none of which can be marked ready or accepted, until it is opened. Defaults to false: a release is born open.",
    )
    .optional(),
});

export const releaseCreateResultSchema = releaseRowSchema;

// -----------------------------------------------------------------------------
// release_update
// -----------------------------------------------------------------------------

export const releaseUpdateParamsSchema = releaseRefSchema.extend({
  new_tag: z
    .string()
    .describe(
      "Retag the release. ⚠️ The tag is the release's URL segment, so changing it BREAKS every link already shared to this release - there is no redirect and no tag history. The UI asks for confirmation before doing this; you have no dialog, so be sure it is what was asked for.",
    )
    .optional(),
  title: z.string().describe("New display title").optional(),
  description: z.string().describe("New description").optional(),
  targetDate: z
    .datetime()
    .describe("New target date. Pass an empty string to clear it.")
    .optional(),
  dependsOn_tag: z
    .string()
    .describe(
      "Tag of the release this one depends on (see release_list): until that one is published, quest_accept refuses this release's quests; the ones already in progress go on. Pass an empty string to clear it. A release cannot depend on itself, even through others.",
    )
    .optional(),
  draft: z
    .boolean()
    .describe(
      "`false` opens a draft release; `true` puts an open one back to draft, refused while it is the default or holds anything but drafts. Omit to leave it as it is.",
    )
    .optional(),
});

export const releaseUpdateResultSchema = releaseRowSchema;

// -----------------------------------------------------------------------------
// release_publish
// -----------------------------------------------------------------------------

export const releasePublishParamsSchema = releaseRefSchema.extend({
  title: z
    .string()
    .describe(
      "Final title for the release (optional, keeps current if omitted)",
    )
    .optional(),
});

export const releasePublishResultSchema = releaseRowSchema;

// -----------------------------------------------------------------------------
// release_attach / release_detach
// -----------------------------------------------------------------------------

export const releaseAttachParamsSchema = releaseRefSchema.extend({
  epic_number: z
    .integer()
    .describe(
      "Per-project number of an epic to put in this release (see epic_list). An epic belongs to at most one release: attaching it here takes it out of whichever release it was in.",
    )
    .optional(),
  quest_shortId: z
    .integer()
    .describe(
      "Per-project shortId of a quest to put in this release (the `#42` in the UI). For loose work that deserves no epic.",
    )
    .optional(),
});

export const releaseAttachResultSchema = z.object({
  ok: z.boolean(),
  tag: z.string(),
});

export const releaseDetachParamsSchema = releaseAttachParamsSchema;

export const releaseDetachResultSchema = releaseAttachResultSchema;

// -----------------------------------------------------------------------------
// release_changelog
// -----------------------------------------------------------------------------

export const releaseChangelogParamsSchema = releaseRefSchema;

export const releaseChangelogResultSchema = z.object({
  markdown: z.string(),
  frozen: z
    .boolean()
    .describe(
      "True once the release is published: the markdown is a snapshot of what it shipped and does not move again.",
    ),
  stats: z.object({
    questCount: z.integer(),
    areaCount: z.integer(),
    contributorCount: z.integer(),
  }),
});

// -----------------------------------------------------------------------------
// release_delete
// -----------------------------------------------------------------------------

export const releaseDeleteParamsSchema = releaseRefSchema;

export const releaseDeleteResultSchema = z.object({ ok: z.boolean() });
