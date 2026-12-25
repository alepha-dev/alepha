import {
  type AttachmentRef,
  type ElementRef,
  type ElementReference,
  ElementReferenceBatcher,
  type ElementReferenceSet,
  formatReference,
  referencedIds,
} from "@lore/core/web";
import { useClient, useInject, useQuery, useStore } from "alepha/react";
import { useMemo } from "react";

import type { FolioAttachmentController } from "../../../../api/controllers/FolioAttachmentController.ts";
import type { FolioController } from "../../../../api/controllers/FolioController.ts";
import type { FolioTreeEntry } from "../../../../api/schemas/folioTreeEntrySchema.ts";
import { currentFolioAttachmentsAtom } from "../../atoms/currentFolioAttachmentsAtom.ts";
import { userFoliosAtom } from "../../atoms/userFoliosAtom.ts";

/**
 * The folios an element body can reference, and a folio's attachments,
 * registered by `KnowledgeShell` on core's `ElementReferenceRegistry` (#E75,
 * #Q2624).
 *
 * ## Where the folio list comes from depends on the element
 *
 * A `folio` element is only ever rendered inside the folios workspace, whose
 * route loader has already filled `userFoliosAtom` and
 * `currentFolioAttachmentsAtom`: the tree pane is built from them. Reading
 * the atoms there rather than fetching is what keeps opening a folio at one
 * request instead of four. Every other element is rendered somewhere those
 * atoms are empty, so it fetches.
 *
 * That is a data-SOURCE difference, not a capability one: both branches
 * produce the same links. It is keyed on `kind` rather than on "is the atom
 * non-empty", because an empty atom is also what a project with no folios
 * looks like.
 *
 * Every folio, not a page of 100 (#Q2510): the `[[` picker cannot suggest a
 * folio it was never sent. A folio the list does not hold is resolved by
 * number through the refs endpoint (#Q2355).
 */
export const useFolioReferences = (
  element: ElementRef,
  content: string,
  picker: boolean,
): ElementReferenceSet => {
  const folioApi = useClient<FolioController>();
  const attachmentApi = useClient<FolioAttachmentController>();
  const batcher = useInject(ElementReferenceBatcher);

  const [atomFolios] = useStore(userFoliosAtom);
  const [atomAttachments] = useStore(currentFolioAttachmentsAtom);

  const inFolioWorkspace = element.kind === "folio";
  const { projectId } = element;

  // Only an `assets/<name>` reference needs the attachment list.
  const hasAssets = /\]\(assets\//i.test(content);

  const namedFolioIds = useMemo(
    () => referencedIds(content, "folio"),
    [content],
  );

  // Fetched, not atom-read, only outside the folio workspace. `enabled`
  // does the gating so the hook order never changes between renders.
  const { data: fetchedFolios } = useQuery<FolioTreeEntry[]>(
    {
      key: ["elementLinks:folios", projectId],
      // The whole tree is the picker's list, wanted once an editor is
      // focused (#Q4817). A viewer resolves the folios its body names
      // through `listFolioRefs`, below.
      enabled: picker && !inFolioWorkspace && projectId > 0,
      staleTime: [5, "minutes"],
      handler: async () => {
        const rows = await folioApi.tree({
          params: { projectId },
        });
        batcher.seed(
          `folio:${projectId}`,
          rows.map((f) => ({
            number: f.shortId,
            title: f.title,
            file: f.file,
          })),
        );
        return rows;
      },
      onError: () => {},
    },
    [folioApi, batcher, projectId, inFolioWorkspace, picker],
  );

  // Attachments hang off ONE folio, so an `assets/` reference is only
  // resolvable for a folio element. Outside the workspace that means
  // fetching by id; a quest or epic body's `assets/` path stays unresolved
  // rather than being looked up project-wide, which is not a thing.
  const { data: fetchedAttachments } = useQuery<AttachmentRef[]>(
    {
      key: ["elementLinks:attachments", String(element.id ?? "")],
      enabled: !inFolioWorkspace && hasAssets && element.id !== undefined,
      staleTime: [1, "minutes"],
      handler: async () => {
        const rows = await attachmentApi.listAttachments({
          params: { folioId: String(element.id) },
        });
        return rows.map((b) => ({
          fileId: b.id,
          shortId: b.shortId,
          name: b.name,
          size: b.size,
          mime: b.mimeType,
        }));
      },
      onError: () => {},
    },
    [attachmentApi, element.id, inFolioWorkspace, hasAssets],
  );

  const folios = inFolioWorkspace ? atomFolios : (fetchedFolios ?? []);

  // Inside the workspace the tree atom is already in memory, so only the
  // folios it does not hold are asked for, and opening a folio that links
  // recent ones costs no request. Outside it the list is itself a fetch
  // still in flight, so every named folio is asked for rather than waiting
  // on it to learn which are missing.
  const missingFolioIds = useMemo(() => {
    if (!inFolioWorkspace) return namedFolioIds.join(",");
    const held = new Set(atomFolios.map((f) => f.shortId));
    return namedFolioIds.filter((id) => !held.has(id)).join(",");
  }, [namedFolioIds, inFolioWorkspace, atomFolios]);

  const { data: namedFolios, loading: namedLoading } = useQuery<
    ElementReference[]
  >(
    {
      key: ["elementLinks:folio-refs", projectId, missingFolioIds],
      enabled: missingFolioIds !== "" && projectId > 0,
      staleTime: [5, "minutes"],
      keepPreviousData: true,
      handler: async () =>
        batcher.load(
          `folio:${projectId}`,
          missingFolioIds.split(",").map(Number),
          async (ids) =>
            (
              await folioApi.listFolioRefs({
                params: { projectId },
                query: { shortIds: ids.join(",") },
              })
            ).map((f) => ({ number: f.shortId, title: f.title, file: f.file })),
        ),
      onError: () => {},
    },
    [folioApi, batcher, projectId, missingFolioIds],
  );

  return useMemo(
    () => ({
      refs: [
        ...folios.map((f) => ({
          number: f.shortId,
          title: f.title,
          file: f.file,
        })),
        ...(namedFolios ?? []),
        // While the list above is asked for again with one more number, the
        // titles that came back since (#Q6356).
        ...(namedLoading
          ? batcher.resolved(
              `folio:${projectId}`,
              missingFolioIds.split(",").map(Number),
            )
          : []),
      ],
      pending: namedLoading,
      // Attachments are not offered: a file is embedded as
      // `![name](assets/<name>)` from the Attachments tab or by dropping it
      // into the editor, never through a wiki-link.
      suggestions: folios.map((f) => {
        const token = formatReference("folio", f.shortId);
        return {
          key: `folio:${f.id}`,
          kind: "folio",
          token,
          label: f.title,
          hint: token,
        };
      }),
      attachments: inFolioWorkspace
        ? atomAttachments.map((b) => ({
            fileId: b.id,
            shortId: b.shortId,
            name: b.name,
            size: b.size,
            mime: b.mimeType,
          }))
        : (fetchedAttachments ?? []),
    }),
    [
      folios,
      namedFolios,
      namedLoading,
      batcher,
      projectId,
      missingFolioIds,
      inFolioWorkspace,
      atomAttachments,
      fetchedAttachments,
    ],
  );
};
