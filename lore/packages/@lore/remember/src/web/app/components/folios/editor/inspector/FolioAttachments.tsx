import { cn, useClipboard, useDialog } from "@alepha/ui";
import { attachmentPreview } from "@alepha/ui/lightbox";
import { InspectorSection, formatAttachmentBytes } from "@lore/core/web";
import { useAction, useClient, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Copy, FileText, Pencil, Trash2 } from "lucide-react";
import type { ReactElement } from "react";

import type { FolioAttachmentController } from "../../../../../../api/controllers/FolioAttachmentController.ts";
import { folioAssetEmbed } from "../../../../../../schemas/folioAssetReference.ts";
import { currentFolioAttachmentsAtom } from "../../../../atoms/currentFolioAttachmentsAtom.ts";

export interface FolioAttachmentsProps {
  folioId: string;
  projectId: number;
  /**
   * Protected folios refuse attachments: plaintext bytes must not sit
   * beside encrypted content. Mirrors `useFolioElementImageUpload`'s own gate.
   */
  disabled?: boolean;
  /**
   * After a rename, with the stored name (the server may have suffixed
   * it). The server rewrote the folio's references; the open draft needs
   * the same rewrite, or its next autosave writes the old ones back.
   */
  onRenamed?: (from: string, to: string) => void;
}

/**
 * The files a folio holds from before a file was a folio of its own
 * (#Q5962): opened, referenced, renamed and deleted here, and shown by the
 * text that names them. Nothing is added to them, a new file goes in the
 * tree, so a folio without any shows nothing.
 */
const FolioAttachments = (
  props: FolioAttachmentsProps,
): ReactElement | null => {
  const { tr } = useI18n();
  const dialog = useDialog();
  const attachmentApi = useClient<FolioAttachmentController>();
  const [attachments, setAttachments] = useStore(currentFolioAttachmentsAtom);
  // The list stays: an attachment is content, and a reader needs to be able
  // to copy its reference. Rename and delete are what close.
  const canWrite = attachmentApi.registerAttachment.can();

  // The list, back into the atom the route loader filled. A `useAction`
  // (#E59, #Q2331) run inside the writes below: a failed re-read is toasted
  // by the root `ActionErrorToaster` on its own.
  const refreshAction = useAction<[], void>(
    {
      handler: async () => {
        setAttachments(
          await attachmentApi.listAttachments({
            params: { folioId: props.folioId },
          }),
        );
      },
    },
    [attachmentApi, props.folioId],
  );

  const removeAction = useAction<[id: string, name: string], void>(
    {
      handler: async (_ctx, id, name) => {
        const confirmed = await dialog.confirm({
          title: tr("folios.editor.inspector.attachments-confirm-delete-title"),
          description: tr(
            "folios.editor.inspector.attachments-confirm-delete",
            { args: [name] },
          ),
          destructive: true,
        });
        if (!confirmed) return;
        await attachmentApi.deleteAttachment({ params: { id } });
        setAttachments(
          attachments.filter((attachment) => attachment.id !== id),
        );
      },
      invalidates: [["folio", props.projectId]],
    },
    [attachmentApi, attachments, dialog, tr],
  );

  const renameAction = useAction<[id: string, current: string], void>(
    {
      handler: async (_ctx, id, current) => {
        const next = await dialog.prompt({
          title: tr("folios.editor.inspector.attachments-rename-title"),
          description: tr("folios.editor.inspector.attachments-rename-body"),
          defaultValue: current,
        });
        if (!next || next.trim() === current) return;
        const renamed = await attachmentApi.renameAttachment({
          params: { id },
          body: { name: next.trim() },
        });
        // The server rewrote the folio's references to the name it STORED,
        // which auto-suffixing may have changed from the one just typed;
        // the open draft follows it (#Q2550).
        props.onRenamed?.(current, renamed.name);
        // Re-read rather than patching the row, for the same suffixing.
        await refreshAction.run();
      },
      invalidates: [["folio", props.projectId]],
    },
    [attachmentApi, dialog, tr],
  );

  // Page-wide across the section's two writes (#E59 rule 10).
  const busy = removeAction.loading || renameAction.loading;

  const { copy: writeClipboard } = useClipboard();

  const copyReference = (name: string): void => {
    void writeClipboard(folioAssetEmbed(name));
  };

  if (attachments.length === 0) return null;

  const actionClass =
    "text-muted-foreground hover:text-foreground hover:bg-hover flex size-6 items-center justify-center rounded disabled:opacity-40";

  return (
    <InspectorSection
      title={tr("folios.editor.inspector.attachments")}
      className="pb-3"
    >
      <ul className="grid grid-cols-2 gap-2">
        {attachments.map((attachment) => {
          const href = `/api/files/${attachment.id}`;
          const isImage =
            attachmentPreview(attachment.name, attachment.mimeType).kind ===
            "image";
          const dot = attachment.name.lastIndexOf(".");
          const extension =
            dot > 0 ? attachment.name.slice(dot + 1).toUpperCase() : "";
          return (
            <li
              key={attachment.id}
              className="border-border bg-background group relative flex min-w-0 flex-col overflow-hidden rounded-lg border"
            >
              <a
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                title={attachment.name}
                className="bg-muted/40 flex aspect-[4/3] items-center justify-center overflow-hidden"
              >
                {isImage ? (
                  <img
                    src={href}
                    alt=""
                    loading="lazy"
                    className="size-full object-cover"
                  />
                ) : (
                  <span className="text-muted-foreground flex flex-col items-center gap-1">
                    <FileText className="size-6" />
                    {extension && (
                      <span className="font-mono text-[10px] tracking-wide">
                        {extension}
                      </span>
                    )}
                  </span>
                )}
              </a>
              <div className="border-border border-t px-2 py-1.5">
                <p
                  className="truncate text-xs font-medium"
                  title={attachment.name}
                >
                  {attachment.name}
                </p>
                <p className="text-muted-foreground text-[11px]">
                  {formatAttachmentBytes(attachment.size)}
                </p>
              </div>
              {/* On hover or keyboard focus, over the preview's corner. */}
              <div className="bg-background/95 border-border absolute top-1.5 right-1.5 flex gap-0.5 rounded-md border p-0.5 opacity-0 shadow-sm transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
                <button
                  type="button"
                  onClick={() => copyReference(attachment.name)}
                  aria-label={tr(
                    "folios.editor.inspector.attachments-copy-ref",
                  )}
                  title={tr("folios.editor.inspector.attachments-copy-ref")}
                  className={actionClass}
                >
                  <Copy className="size-3.5" />
                </button>
                <button
                  type="button"
                  disabled={props.disabled || !canWrite || busy}
                  onClick={() =>
                    void renameAction.run(attachment.id, attachment.name)
                  }
                  aria-label={tr("folios.editor.tree.rename")}
                  title={tr("folios.editor.tree.rename")}
                  className={actionClass}
                >
                  <Pencil className="size-3.5" />
                </button>
                <button
                  type="button"
                  disabled={props.disabled || !canWrite || busy}
                  onClick={() =>
                    void removeAction.run(attachment.id, attachment.name)
                  }
                  aria-label={tr("folio.action.delete")}
                  title={tr("folio.action.delete")}
                  className={cn(actionClass, "hover:text-danger-text")}
                >
                  <Trash2 className="size-3.5" />
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </InspectorSection>
  );
};

export default FolioAttachments;
