import { linkSourceKindSchema, linkTargetKindSchema } from "@lore/core/schemas";
import { type Infer, z } from "alepha";

import { folioLastWriteSchema } from "./folioLastWriteSchema.ts";
import { folioRowSchema } from "./folioRowSchema.ts";
import { hydratedFolioAttachmentSchema } from "./hydratedFolioAttachmentSchema.ts";

/**
 * Resolved outbound + inbound `[[wiki-link]]` refs for a folio.
 */
/**
 * Per-ref directory ancestor chain (root → … → direct parent) for a folio
 * referenced from another folio. Used by the backlinks panel to display
 * the full path (e.g. `specs/apps/admin`) rather than the bare folio
 * title, which is often ambiguous once paths are in use. Quest refs and
 * folios living at project root come back without `path`.
 */
const folioRefPathSchema = z.array(
  z.object({
    shortId: z.integer(),
    name: z.string(),
  }),
);

export const folioLinksSchema = z.object({
  outbound: z.array(
    z.object({
      kind: linkTargetKindSchema,
      // The number an entity is addressed by: a folio's / quest's
      // `shortId`, an epic's `number`. One field across every kind so the
      // Links tab renders one row shape.
      shortId: z.integer(),
      title: z.string(),
      path: folioRefPathSchema.optional(),
      // Releases only: what `/releases/:releaseTag` navigates by. Absent on
      // every other kind, and on a release that has no tag, which the Links
      // tab then shows without a link.
      tag: z.string().optional(),
      // External pull requests (GitHub / GitLab): external URL when the
      // target lives outside Lore.
      url: z.string().optional(),
    }),
  ),
  // Inbound can come from any element that carries a body — a folio, a
  // quest, an epic (and comments once they exist). `attachment` is absent by
  // construction: it has bytes, not content, so nothing inside it links.
  inbound: z.array(
    z.object({
      kind: linkSourceKindSchema,
      shortId: z.integer(),
      title: z.string(),
      path: folioRefPathSchema.optional(),
    }),
  ),
});

/**
 * Server-computed virtual fields attached to a folio resource. Matches
 * the `QuestResource.metadata` convention — anything derived per-request
 * (not stored on the row) lives here, behind a `metadata` namespace so
 * future additions don't collide with entity columns.
 *
 * `links` is opt-in: only populated when the caller passes
 * `withLinks=true` (e.g. the folio-view route loader). Other endpoints
 * return `metadata: {}`.
 */
/**
 * Directory ancestor chain (root → … → direct parent) for a folio.
 * Same shape folio directories carry on `listContents`. Empty
 * array when the folio lives at the project root.
 */
const folioPathSchema = z.array(
  z.object({
    shortId: z.integer(),
    name: z.string(),
  }),
);

const folioMetadataSchema = z.object({
  links: folioLinksSchema.optional(),
  path: folioPathSchema.optional(),
  /**
   * The folio's attachments, same shape `FolioAttachmentController.listAttachments`
   * returns. Opt-in via `withAttachments=true` so the workspace gets them in
   * the call that fetches the folio instead of a second round-trip it
   * could only start once the folio's `id` was known.
   */
  attachments: z.array(hydratedFolioAttachmentSchema).optional(),
  /**
   * The stored file of a `file` folio, on every detail read (#Q5961).
   * Absent when its row is gone.
   */
  file: hydratedFolioAttachmentSchema.optional(),
  /**
   * Who changed the folio last, opt-in via `withLastWrite=true` (#Q5960).
   */
  lastWrite: folioLastWriteSchema.optional(),
  /**
   * The epic that files the folio, named: opt-in via `withEpic=true`, for
   * `folio_get`, which reports it and would otherwise pay a round trip for
   * it after the folio came back (#Q2636). Absent when nothing files it, or
   * without Work.
   */
  epic: z
    .object({
      number: z.integer(),
      title: z.string(),
      status: z.string(),
    })
    .optional(),
});

/**
 * Folio entity + server-computed `metadata`. Resource is what the API
 * exposes; the bare entity (`folios.schema`) stays the canonical DB
 * shape. `metadata` is optional because only some endpoints compute it
 * (e.g. `getByShortId?withLinks=true`); `list`/`get`/`create`/`update`
 * return the bare entity.
 */
export const folioResourceSchema = folioRowSchema.extend({
  metadata: folioMetadataSchema.optional(),
});

export type FolioLinks = Infer<typeof folioLinksSchema>;
export type FolioPath = Infer<typeof folioPathSchema>;
export type FolioMetadata = Infer<typeof folioMetadataSchema>;
export type FolioResource = Infer<typeof folioResourceSchema>;
