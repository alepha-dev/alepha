import { useDialog } from "@alepha/ui";
import type { I18n } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";

/**
 * The confirmation every Mark landed asks first (#Q5103): the quest view,
 * the epic view and a landing card dropped onto Completed. Mark landed
 * completes the work without its pull request merging, and leaves that pull
 * request alone, so the copy names it: the reader decides with it in view.
 *
 * Resolves `true` once the reader confirms.
 */
export const useConfirmMarkLanded = () => {
  const dialog = useDialog();
  const { tr } = useI18n<I18n, "en">();
  return (
    reference: string,
    pullRequests: Array<{ url: string; number?: number; repo?: string }>,
  ): Promise<boolean> => {
    const named = pullRequests.map((it) =>
      it.number ? `${it.repo ?? ""}#${it.number}` : it.url,
    );
    return dialog.confirm({
      title: tr("landing.markLanded.title", { args: [reference] }),
      description: named.length
        ? tr("landing.markLanded.confirm", {
            args: [reference, named.join(", ")],
          })
        : tr("landing.markLanded.confirmNone", { args: [reference] }),
      confirmLabel: tr("landing.markLanded.action"),
      cancelLabel: tr("common.cancel"),
    });
  };
};
